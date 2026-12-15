#!/usr/bin/env python3
"""Download the official GAIA Level 3 validation data for local evaluation only."""

import argparse
import json
import shutil
from pathlib import Path

from huggingface_hub import hf_hub_download
import pyarrow.parquet as pq

REPO = "gaia-benchmark/GAIA"
SPLIT = "2023/validation"


def fetch(filename):
    return Path(hf_hub_download(repo_id=REPO, repo_type="dataset",
                                filename=f"{SPLIT}/{filename}", token=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", type=Path, default=Path(__file__).resolve().parent)
    args = parser.parse_args()
    out_dir = args.out_dir.resolve()
    files_dir = out_dir / "files"
    files_dir.mkdir(parents=True, exist_ok=True)

    rows = pq.read_table(fetch("metadata.level3.parquet")).to_pylist()
    if len(rows) != 26 or any(str(row["Level"]) != "3" for row in rows):
        raise RuntimeError("Expected 26 GAIA 2023 Level 3 validation rows")

    items = []
    for row in rows:
        filename = row.get("file_name") or None
        if filename:
            if Path(filename).name != filename or "/" in filename or "\\" in filename:
                raise ValueError("Unexpected attachment path in GAIA metadata")
            shutil.copyfile(fetch(filename), files_dir / filename)
        answer = row["Final answer"]
        if answer is None or not str(answer).strip():
            raise ValueError("Missing validation reference answer")
        items.append({
            "task_id": row["task_id"],
            "level": 3,
            "question": row["Question"],
            "answer": answer,
            "file_name": filename,
        })

    (out_dir / "gaia-level3.json").write_text(
        json.dumps(items, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"Prepared {len(items)} Level 3 validation questions locally.")
    print("Keep downloaded questions, answers, attachments and run outputs private.")


if __name__ == "__main__":
    main()
