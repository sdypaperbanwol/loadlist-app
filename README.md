# 상차대기 (조회 전용 앱)

- 화면·기능: 이 repo 루트의 `index.html`, `app.js`, `logic.js`, `net.js`, `style.css` (GitHub Pages로 공개). 고쳐서 올리면 앱에 바로 반영됩니다.
- APK 껍데기: `capacitor.config.json`, `package.json`, `shell/`, `.github/workflows/build-apk.yml`. APK를 다시 만들 때만(앱 설정 변경) Actions → "APK 만들기" → Run workflow.
- TMS/SCM/scale 계정과 scale 주소는 코드에 없고 각 폰의 설정에서 입력합니다.

## PC 프로그램 (exe)
- `loadlist_proxy.py` → Actions "PC 프로그램 exe 만들기"(Run workflow)로 `loadlist_x64.exe`, `loadlist_x86.exe` 를 만들어 Artifacts(`loadlist-exe`)로 받습니다.
- exe 를 실행하면 최신 화면을 GitHub Pages 에서 받아 크롬/엣지 창으로 열고, TMS·SCM·scale 요청은 이 프로그램이 대신 전달합니다 (`*.dygroup.co.kr` 만 허용).
- 화면(`index.html` 등)을 고쳐 올리면 다음에 켤 때 바로 반영됩니다. exe 는 `loadlist_proxy.py` 를 고쳤을 때만 다시 만듭니다.
