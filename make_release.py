# -*- coding: utf-8 -*-
"""
상차대기 PC 프로그램 자동 업데이트용 version.json 만들기 (Actions "PC 프로그램 exe 만들기"가 자동으로 실행함)

사용법: python make_release.py 1.0 dist/loadlist_x64.exe dist/loadlist_x86.exe
각 exe 의 SHA-256 을 계산해 version.json 의 loadlist 항목만 새 버전으로 고쳐 저장한다.
올리는 순서: 1) exe(dist 폴더)  2) version.json
"""
import hashlib, json, os, sys

PRODUCT = "loadlist"
BASE = "https://raw.githubusercontent.com/sdypaperbanwol/loadlist-app/main/dist/"


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 1
    ver, x64 = sys.argv[1], sys.argv[2]
    x86 = sys.argv[3] if len(sys.argv) > 3 else None
    out = os.path.join(os.path.dirname(os.path.abspath(sys.argv[0])), "version.json")
    try:
        with open(out, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        data = {}
    item = {"version": ver, "x64": {"url": BASE + os.path.basename(x64), "sha256": sha256(x64)}}
    if x86:
        item["x86"] = {"url": BASE + os.path.basename(x86), "sha256": sha256(x86)}
    data[PRODUCT] = item
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(json.dumps(item, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
