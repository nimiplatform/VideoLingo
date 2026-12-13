import os
from pathlib import Path
import tempfile
import unittest

import pandas as pd


class SourceCueTranslationTests(unittest.TestCase):
    def test_numeric_cues_and_formula_like_text_stay_literal_through_the_export(self):
        from core._1_ytdlp import write_input_manifest
        from core._2_import_subtitles import read_cues
        from core._5_split_sub import split_for_sub_main
        from core._6_gen_sub import align_timestamp_main
        from core.utils.models import _4_2_TRANSLATION
        from core.utils.subtitle_table import read_subtitle_table, write_subtitle_table

        lines = ["007", "NA", "003"]
        captions = ["=1+2", "#N/A", "012"]
        old = Path.cwd()
        with tempfile.TemporaryDirectory() as directory:
            try:
                os.chdir(directory)
                Path("output/log").mkdir(parents=True)
                cues = "".join(f"{i}\n00:00:0{i},014 --> 00:00:0{i},876\n{text}\n\n"
                               for i, text in enumerate(lines, 1))
                Path("source.srt").write_text(cues, encoding="utf-8")
                write_input_manifest("source.srt", "subtitle", subtitle_file="source.srt")
                write_subtitle_table(pd.DataFrame({"Source": lines, "Translation": captions}), _4_2_TRANSLATION)
                self.assertEqual(read_subtitle_table(_4_2_TRANSLATION)["Translation"].tolist(), captions)
                split_for_sub_main()
                align_timestamp_main()
                exported = read_cues(Path("output/src.srt").read_bytes())
                self.assertEqual(exported, read_cues(cues.encode("utf-8")))
                spoken = read_cues(Path("output/audio/src_subs_for_audio.srt").read_bytes())
                self.assertEqual(spoken, exported)
            finally:
                os.chdir(old)

    def test_import_preserves_exact_boundaries_and_does_not_require_word_timing(self):
        from core._1_ytdlp import write_input_manifest
        from core._2_import_subtitles import read_cues, save_cue_lines
        from core._6_gen_sub import align_timestamp, read_timing_source
        from core.utils.models import _3_2_SPLIT_BY_MEANING

        cues = ("1\n00:00:00,123 --> 00:00:02,001\nHello world.\n\n"
                "2\n00:00:02,409 --> 00:00:03,098\nThank you.\n")
        old = Path.cwd()
        with tempfile.TemporaryDirectory() as directory:
            try:
                os.chdir(directory)
                Path("source.srt").write_text(cues, encoding="utf-8")
                write_input_manifest("source.srt", "subtitle", subtitle_file="source.srt")
                save_cue_lines(read_cues(cues.encode("utf-8")))
                lines = Path(_3_2_SPLIT_BY_MEANING).read_text(encoding="utf-8").splitlines()
                self.assertEqual(lines, ["Hello world.", "Thank you."])
                original = read_timing_source()
                translations = pd.DataFrame({"Source": lines, "Translation": ["你好", "谢谢"]})
                result = align_timestamp(original, translations, [("src.srt", ["Source"])], "output")
                self.assertEqual(result["timestamp"].tolist(),
                                 ["00:00:00,123 --> 00:00:02,001", "00:00:02,409 --> 00:00:03,098"])
                self.assertEqual(read_cues(Path("output/src.srt").read_bytes()), read_cues(cues.encode("utf-8")))
                with self.assertRaisesRegex(ValueError, "no longer correspond"):
                    align_timestamp(original, translations.iloc[::-1], [], None)
            finally:
                os.chdir(old)
