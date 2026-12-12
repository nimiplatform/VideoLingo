"""Original URL downloads and Excel task columns; no model execution."""
from contextlib import closing
import ipaddress
import socket
from pathlib import Path
from urllib.parse import urlparse
from zipfile import ZipFile

from core.asr_backend.nimi_result import SUPPORTED_LANGUAGES

_CGNAT_NETWORK = ipaddress.ip_network('100.64.0.0/10')
_BENCHMARK_NETWORK = ipaddress.ip_network('198.18.0.0/15')
_IPV4_LINK_LOCAL = ipaddress.ip_network('169.254.0.0/16')
_IPV6_ULA = ipaddress.ip_network('fc00::/7')
_IPV6_LINK_LOCAL = ipaddress.ip_network('fe80::/10')
_NAT64_WELL_KNOWN = ipaddress.ip_network('64:ff9b::/96')
_NAT64_LOCAL = ipaddress.ip_network('64:ff9b:1::/48')


def validate_public_ip(address):
    """Reject loopback, RFC1918, link-local, CGNAT, multicast, reserved, unspecified, and mapped private IPs."""
    if isinstance(address, str):
        if '%' in address:
            raise ValueError('Download URL must resolve to a public IP address')
        ip = ipaddress.ip_address(address)
    else:
        ip = address

    if getattr(ip, 'scope_id', None):
        raise ValueError('Download URL must resolve to a public IP address')

    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            validate_public_ip(ip.ipv4_mapped)
        if ip.sixtofour is not None:
            validate_public_ip(ip.sixtofour)
        if ip.teredo is not None:
            for part in ip.teredo:
                validate_public_ip(part)
        if ip in _IPV6_ULA or ip in _IPV6_LINK_LOCAL or ip in _NAT64_WELL_KNOWN or ip in _NAT64_LOCAL:
            raise ValueError('Download URL must resolve to a public IP address')
    else:
        if ip in _CGNAT_NETWORK or ip in _BENCHMARK_NETWORK or ip in _IPV4_LINK_LOCAL:
            raise ValueError('Download URL must resolve to a public IP address')

    if (
        not ip.is_global
        or ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    ):
        raise ValueError('Download URL must resolve to a public IP address')
    return ip


def validate_public_download_url(url):
    """Ensure URL uses http(s) and its host resolves exclusively to public routable IP addresses."""
    if not isinstance(url, str) or not url or url != url.strip() or any(ch.isspace() or ord(ch) < 32 for ch in url):
        raise ValueError('Use an HTTP or HTTPS media URL')
    parsed = urlparse(url)
    if parsed.scheme not in {'https', 'http'} or not parsed.netloc:
        raise ValueError('Use an HTTP or HTTPS media URL')
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError('Use an HTTP or HTTPS media URL') from exc
    host = parsed.hostname
    if not host:
        raise ValueError('Use an HTTP or HTTPS media URL')
    normalized_host = host.rstrip('.').lower()
    if not normalized_host or normalized_host == 'localhost' or normalized_host.endswith('.localhost') or '%' in host:
        raise ValueError('Download URL must resolve to a public IP address')

    try:
        literal_ip = ipaddress.ip_address(host)
    except ValueError:
        literal_ip = None
    if literal_ip is not None:
        validate_public_ip(literal_ip)
        return parsed

    resolved_port = port or (443 if parsed.scheme == 'https' else 80)
    try:
        infos = socket.getaddrinfo(host, resolved_port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise ValueError('Could not resolve download URL host') from exc
    if not infos:
        raise ValueError('Could not resolve download URL host')

    resolved_any = False
    for _family, _socktype, _proto, _canonname, sockaddr in infos:
        if not sockaddr:
            continue
        validate_public_ip(sockaddr[0])
        resolved_any = True
    if not resolved_any:
        raise ValueError('Could not resolve download URL host')
    return parsed


def zip_subtitles(request, workspace):
    from zipfile import ZIP_DEFLATED
    names = {'src.srt', 'trans.srt', 'src_trans.srt', 'trans_src.srt', 'audio/src_subs_for_audio.srt', 'audio/trans_subs_for_audio.srt'}
    output = workspace / 'subtitles.zip'
    with ZipFile(output, 'w', compression=ZIP_DEFLATED) as archive:
        for item in request['files']:
            source = Path(item['file']).resolve(strict=True)
            source.relative_to(workspace)
            if item['name'] not in names:
                raise ValueError('Unexpected subtitle archive entry')
            archive.write(source, item['name'])
    return {'file': str(output)}


def read_task_sheet(request, workspace):
    from openpyxl import load_workbook

    filename = Path(request['file']).resolve(strict=True)
    filename.relative_to(workspace)
    with ZipFile(filename) as archive:
        if sum(entry.file_size for entry in archive.infolist()) > 32 * 1024 ** 2:
            raise ValueError('The workbook expands beyond 32 MiB')
    columns = ['Video File', 'Source Language', 'Target Language', 'Dubbing', 'Status']
    with filename.open('rb') as stream, closing(
        load_workbook(stream, read_only=True, data_only=False, keep_links=False)
    ) as book:
        sheet = book.active
        if sheet.max_row > 1001 or sheet.max_column > 32:
            raise ValueError('Use a task sheet with at most 1000 rows and 32 columns')
        cells = sheet.iter_rows()
        header = [str(cell.value).strip() if cell.value is not None else '' for cell in next(cells)]
        if any(header.count(name) != 1 for name in columns):
            raise ValueError('Expected one of each column: ' + ', '.join(columns))
        result = []
        for number, row in enumerate(cells, 2):
            if not any(cell.value is not None for cell in row):
                continue
            if any(cell.data_type == 'f' for cell in row):
                raise ValueError(f'Row {number}: use literal task values, not formulas')
            values = {name: row[header.index(name)].value for name in columns}
            source = str(values['Video File'] or '').strip()
            language = str(values['Source Language'] or '').strip()
            language_specified = bool(language)
            if language.lower() == 'auto':
                language = ''
            target = str(values['Target Language'] or '').strip()
            status = str(values['Status'] or '').strip()
            dub = values['Dubbing']
            if not source or len(source) > 4096:
                raise ValueError(f'Row {number}: missing or oversized Video File')
            if (language and language not in SUPPORTED_LANGUAGES) or len(target) > 80:
                raise ValueError(f'Row {number}: unsupported source language or target name')
            if dub not in (None, '', 0, 1, '0', '1'):
                raise ValueError(f'Row {number}: Dubbing must be 0 or 1')
            is_url = urlparse(source).scheme.lower() in {'http', 'https'}
            if is_url and not urlparse(source).netloc:
                raise ValueError(f'Row {number}: invalid media URL')
            if not is_url and (Path(source).name != source or '/' in source or '\\' in source):
                raise ValueError(f'Row {number}: select the local media by filename, without directory paths')
            result.append({'row': number, 'videoFile': source, 'isUrl': is_url, 'sourceLanguage': language, 'sourceLanguageSpecified': language_specified,
                           'targetLanguage': target, 'dubbing': dub in (1, '1'), 'status': status,
                           'selected': not status or 'error' in status.lower()})
        if not result:
            raise ValueError('The task sheet contains no media rows')
        return {'rows': result}


def download_url(request, workspace):
    url = request.get('url')
    validate_public_download_url(url)
    resolution = request.get('resolution')
    if resolution not in {'360', '480', '720', '1080', 'best'}:
        raise ValueError('Choose a supported download resolution')
    proxy = request.get('proxy')
    if request.get('fromTunnel') and proxy is not None and proxy != '':
        raise ValueError('Custom download proxies are not allowed over the remote tunnel')
    if proxy is not None and not isinstance(proxy, str):
        raise ValueError('Invalid download proxy')
    cookies = request.get('cookiesPath', '')
    if cookies:
        Path(cookies).resolve(strict=True).relative_to(workspace)
    from ruamel.yaml import YAML
    from core._1_ytdlp import download_video_ytdlp, find_video_files

    youtube = {'cookies_path': cookies}
    if proxy is not None:
        youtube['proxy'] = proxy
    with open('config.yaml', 'w', encoding='utf-8') as file:
        YAML().dump({'youtube': youtube, 'allowed_video_formats': ['mp4', 'mov', 'avi', 'mkv', 'flv', 'wmv', 'webm']}, file)
    download_video_ytdlp(url, resolution=resolution)
    video = Path(find_video_files()).resolve(strict=True)
    video.relative_to(workspace)
    if not (0 < video.stat().st_size <= 4 * 1024 ** 3):
        raise ValueError('Downloaded media must be non-empty and at most 4 GB')
    mime = {'mp4': 'video/mp4', 'mov': 'video/quicktime', 'avi': 'video/x-msvideo', 'mkv': 'video/x-matroska',
            'flv': 'video/x-flv', 'wmv': 'video/x-ms-wmv', 'webm': 'video/webm'}[video.suffix[1:].lower()]
    return {'file': str(video), 'name': video.name, 'mediaType': mime}
