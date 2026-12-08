"""Unit tests for SSRF IP rejection and remote tunnel proxy enforcement in core.import_tasks."""
import os
import socket
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core import import_tasks


def _fake_addrinfo(*ips):
    result = []
    for ip in ips:
        family = socket.AF_INET6 if ':' in ip else socket.AF_INET
        sockaddr = (ip, 443, 0, 0) if family == socket.AF_INET6 else (ip, 443)
        result.append((family, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', sockaddr))
    return result


class DownloadUrlSsrfTests(unittest.TestCase):
    def test_rejects_non_http_schemes_and_malformed_urls(self):
        bad_urls = [
            '',
            '   ',
            'file:///etc/passwd',
            'file:///C:/Windows/System32/drivers/etc/hosts',
            'ftp://example.com/video.mp4',
            'gopher://127.0.0.1:70/_GET',
            'javascript:alert(1)',
            'http:///missing-host.mp4',
            'https://example.com:99999/clip.mp4',
            ' https://example.com/clip.mp4',
            'https://example.com/clip.mp4\nX-Injected: 1',
            None,
        ]
        for url in bad_urls:
            with self.subTest(url=url):
                with self.assertRaisesRegex(ValueError, 'HTTP or HTTPS'):
                    import_tasks.validate_public_download_url(url)

    def test_rejects_literal_non_public_ips_and_localhost(self):
        ssrf_urls = [
            'http://localhost/clip.mp4',
            'http://localhost./clip.mp4',
            'http://api.localhost/clip.mp4',
            'http://127.0.0.1/clip.mp4',
            'http://127.0.0.1:8080/clip.mp4',
            'http://127.255.255.254/clip.mp4',
            'http://0.0.0.0/clip.mp4',
            'http://10.0.0.1/clip.mp4',
            'http://172.16.0.1/clip.mp4',
            'http://172.31.255.254/clip.mp4',
            'http://192.168.1.1/clip.mp4',
            'http://169.254.169.254/latest/meta-data/',
            'http://169.254.0.1/clip.mp4',
            'http://100.64.0.1/clip.mp4',
            'http://100.127.255.254/clip.mp4',
            'http://198.18.0.1/clip.mp4',
            'http://224.0.0.1/clip.mp4',
            'http://240.0.0.1/clip.mp4',
            'http://[::1]/clip.mp4',
            'http://[::]/clip.mp4',
            'http://[fc00::1]/clip.mp4',
            'http://[fd12:3456:789a::1]/clip.mp4',
            'http://[fe80::1]/clip.mp4',
            'http://[fe80::1%25eth0]/clip.mp4',
            'http://[ff02::1]/clip.mp4',
            'http://[::ffff:127.0.0.1]/clip.mp4',
            'http://[::ffff:10.0.0.1]/clip.mp4',
            'http://[::ffff:169.254.169.254]/clip.mp4',
            'http://[::ffff:100.64.0.1]/clip.mp4',
            'http://[::ffff:7f00:1]/clip.mp4',
            'http://[64:ff9b::127.0.0.1]/clip.mp4',
            'http://[2002:7f00:1::1]/clip.mp4',
            'http://example.com@127.0.0.1/clip.mp4',
        ]
        with patch.object(socket, 'getaddrinfo', side_effect=AssertionError('DNS must not run for literal/localhost rejections')):
            for url in ssrf_urls:
                with self.subTest(url=url):
                    with self.assertRaisesRegex(ValueError, 'public IP'):
                        import_tasks.validate_public_download_url(url)

    def test_rejects_dns_resolved_non_public_ips_including_mixed_results(self):
        cases = [
            ('loopback-v4', ['127.0.0.1']),
            ('rfc1918-10', ['10.1.2.3']),
            ('rfc1918-172', ['172.20.0.5']),
            ('rfc1918-192', ['192.168.100.2']),
            ('cloud-metadata', ['169.254.169.254']),
            ('cgnat', ['100.64.10.20']),
            ('multicast-v4', ['224.0.0.251']),
            ('reserved-v4', ['240.0.0.1']),
            ('unspecified-v4', ['0.0.0.0']),
            ('loopback-v6', ['::1']),
            ('ula-v6', ['fd00::1']),
            ('link-local-v6', ['fe80::1']),
            ('scoped-v6', ['fe80::1%eth0']),
            ('mapped-loopback-v6', ['::ffff:127.0.0.1']),
            ('mapped-rfc1918-v6', ['::ffff:10.0.0.1']),
            ('mapped-metadata-v6', ['::ffff:169.254.169.254']),
            ('mapped-cgnat-v6', ['::ffff:100.64.0.5']),
            ('mixed-public-and-private', ['93.184.216.34', '10.0.0.1']),
            ('mixed-public-and-loopback-v6', ['93.184.216.34', '::1']),
        ]
        for label, resolved_ips in cases:
            with self.subTest(case=label):
                with patch.object(socket, 'getaddrinfo', return_value=_fake_addrinfo(*resolved_ips)):
                    with self.assertRaisesRegex(ValueError, 'public IP'):
                        import_tasks.validate_public_download_url('https://rebind.example.test/watch?v=1')

    def test_rejects_unresolvable_or_empty_dns_results(self):
        with patch.object(socket, 'getaddrinfo', side_effect=socket.gaierror('Name or service not known')):
            with self.assertRaisesRegex(ValueError, 'Could not resolve'):
                import_tasks.validate_public_download_url('https://nonexistent.invalid/clip.mp4')

        with patch.object(socket, 'getaddrinfo', return_value=[]):
            with self.assertRaisesRegex(ValueError, 'Could not resolve'):
                import_tasks.validate_public_download_url('https://empty-dns.invalid/clip.mp4')

    def test_allows_valid_public_urls(self):
        with patch.object(socket, 'getaddrinfo', return_value=_fake_addrinfo('93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946')):
            parsed = import_tasks.validate_public_download_url('https://video.example.com/watch?v=public')
            self.assertEqual(parsed.hostname, 'video.example.com')

        with patch.object(socket, 'getaddrinfo', side_effect=AssertionError('Literal public IP skips DNS')):
            parsed_v4 = import_tasks.validate_public_download_url('https://93.184.216.34/clip.mp4')
            self.assertEqual(parsed_v4.hostname, '93.184.216.34')
            parsed_v6 = import_tasks.validate_public_download_url('https://[2606:2800:220:1:248:1893:25c8:1946]/clip.mp4')
            self.assertEqual(parsed_v6.hostname, '2606:2800:220:1:248:1893:25c8:1946')


class DownloadUrlTunnelProxyTests(unittest.TestCase):
    def _run_download(self, request):
        with tempfile.TemporaryDirectory() as temp_dir:
            workspace = Path(temp_dir).resolve()
            previous_cwd = os.getcwd()
            os.chdir(workspace)
            try:
                fake_video = workspace / 'output' / 'clip.mp4'

                def fake_ytdlp(url, resolution='1080'):
                    fake_video.parent.mkdir(parents=True, exist_ok=True)
                    fake_video.write_bytes(b'fake-mp4-bytes')

                with (
                    patch.object(socket, 'getaddrinfo', return_value=_fake_addrinfo('93.184.216.34')),
                    patch('core._1_ytdlp.download_video_ytdlp', side_effect=fake_ytdlp) as mock_dl,
                    patch('core._1_ytdlp.find_video_files', return_value=str(fake_video)),
                ):
                    result = import_tasks.download_url(request, workspace)
                    config_text = (workspace / 'config.yaml').read_text(encoding='utf-8')
                    return result, config_text, mock_dl
            finally:
                os.chdir(previous_cwd)

    def test_rejects_custom_proxy_over_remote_tunnel(self):
        for bad_proxy in ('http://127.0.0.1:7890', 'socks5://10.0.0.1:1080', 'http://proxy.example.com:8080', '   '):
            with self.subTest(proxy=bad_proxy), tempfile.TemporaryDirectory() as temp_dir:
                workspace = Path(temp_dir).resolve()
                with (
                    patch.object(socket, 'getaddrinfo', return_value=_fake_addrinfo('93.184.216.34')),
                    patch('core._1_ytdlp.download_video_ytdlp') as mock_dl,
                ):
                    with self.assertRaisesRegex(ValueError, 'remote tunnel'):
                        import_tasks.download_url(
                            {
                                'url': 'https://video.example.com/watch?v=1',
                                'resolution': '1080',
                                'proxy': bad_proxy,
                                'fromTunnel': True,
                            },
                            workspace,
                        )
                    mock_dl.assert_not_called()

    def test_allows_tunneled_download_without_custom_proxy_or_in_direct_mode(self):
        for proxy_fields in ({}, {'proxy': None}, {'proxy': ''}):
            with self.subTest(proxy_fields=proxy_fields):
                result, _config, mock_dl = self._run_download(
                    {
                        'url': 'https://video.example.com/watch?v=1',
                        'resolution': '1080',
                        'fromTunnel': True,
                        **proxy_fields,
                    }
                )
                mock_dl.assert_called_once()
                self.assertEqual(result['name'], 'clip.mp4')
                self.assertEqual(result['mediaType'], 'video/mp4')

    def test_allows_custom_proxy_for_local_desktop_download(self):
        result, config_text, mock_dl = self._run_download(
            {
                'url': 'https://video.example.com/watch?v=1',
                'resolution': '720',
                'proxy': 'http://127.0.0.1:7890',
                'fromTunnel': False,
            }
        )
        mock_dl.assert_called_once()
        self.assertEqual(result['name'], 'clip.mp4')
        self.assertIn('http://127.0.0.1:7890', config_text)


if __name__ == '__main__':
    unittest.main()
