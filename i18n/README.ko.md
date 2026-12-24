# Zotero PDF2zh (YK) 4.2.20

Zotero에서 원본 PDF를 마우스 오른쪽 버튼으로 클릭하면 대역본이나 번역본을 같은 문헌에 첨부할 수 있습니다.

[简体中文](../README.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Italiano](README.it.md)

## Windows x64 설치

[Zotero XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.20/zotero-pdf-2-zh.xpi) · [Server ZIP](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.20/server.zip) · [v4.2.20](https://github.com/yankang104/zotero-pdf2zh/releases/tag/v4.2.20)

1. [Zotero](https://www.zotero.org/download/)에서 **도구 → 플러그인**을 열고 톱니바퀴 메뉴에서 파일로 설치를 선택합니다. `zotero-pdf-2-zh.xpi`는 압축을 풀지 않고 선택합니다.
2. 쓰기 가능한 새 폴더에 `server.zip`을 모두 풉니다. **`server/Start-Server-Windows.cmd`**를 두 번 클릭하고 **翻译环境已就绪**(준비 완료)가 표시될 때까지 기다립니다. 번역 중에는 창을 열어 둡니다.
3. 원문 PDF 첨부 파일을 마우스 오른쪽 버튼으로 클릭하고 YK 메뉴에서 대역 PDF 번역을 선택합니다. 번역본은 같은 문헌에 첨부됩니다.

첫 실행 시 인터넷을 통해 Python, 의존 패키지, 엔진, 글꼴, 레이아웃 모델을 자동으로 다운로드하고 다음 실행부터 재사용합니다. 온라인 번역 업체에 문서 내용이 전송되며 요금이 발생할 수 있습니다. YK 4.2.4~4.2.6에서 업데이트하는 경우 이번 XPI를 한 번 수동으로 설치하고 기존 서버 폴더를 보관하세요.

![YK 화면 파일과 예시 데이터로 렌더링한 설정 화면입니다.](../docs/public/yk/settings.png)

*YK 화면 파일과 예시 데이터로 렌더링한 설정 화면입니다.*

[Windows / macOS / Linux](../docs/en/guide/installation.md) · [API & Server](../docs/en/guide/configuration.md) · [GitHub Issues](https://github.com/yankang104/zotero-pdf2zh/issues)

[YK · yankang104](https://github.com/yankang104/zotero-pdf2zh) · [Upstream · guaguastandup](https://github.com/guaguastandup/zotero-pdf2zh) · [AGPLv3](../LICENSE)
