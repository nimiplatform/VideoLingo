"""Keep subtitle text literal across the translation and alignment workbooks."""
import pandas as pd


def read_subtitle_table(path):
    return pd.read_excel(path, dtype={"Source": str, "Translation": str}, keep_default_na=False)


def write_subtitle_table(frame, path):
    with pd.ExcelWriter(path, engine="openpyxl") as writer:
        frame.to_excel(writer, index=False)
        sheet = writer.book.active
        for field in ("Source", "Translation"):
            column = frame.columns.get_loc(field) + 1
            for (cell,) in sheet.iter_rows(min_row=2, min_col=column, max_col=column):
                # openpyxl infers formulas and Excel errors even from text.
                if cell.data_type in ("f", "e"):
                    cell.data_type = "s"
