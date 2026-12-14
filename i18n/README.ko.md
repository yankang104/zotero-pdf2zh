# Zotero PDF2zh (YK) 4.2.6

Zotero에서 원본 PDF를 마우스 오른쪽 버튼으로 클릭하면 대역본이나 번역본을 같은 문헌에 첨부할 수 있습니다.

[简体中文](../README.md) · [English](README.en.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Français](README.fr.md) · [Italiano](README.it.md)

## Windows x64 설치

[Zotero XPI](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.6/zotero-pdf-2-zh.xpi) · [Server ZIP](https://github.com/yankang104/zotero-pdf2zh/releases/download/v4.2.6/server.zip) · [v4.2.6](https://github.com/yankang104/zotero-pdf2zh/releases/tag/v4.2.6)

1. [Zotero](https://www.zotero.org/download/)와 [uv](https://docs.astral.sh/uv/getting-started/installation/)를 설치한 후 새 PowerShell 창에서 `uv python install 3.12`를 실행합니다.
2. 쓰기 가능한 새 폴더에 ZIP 전체를 풀고 `server/Start-Server-Windows.cmd`를 실행합니다. 번역 중에는 창을 열어 두세요. 처음에는 인터넷 연결이 필요합니다.
3. Zotero 플러그인 관리 화면의 톱니바퀴 메뉴에서 파일로 설치를 선택하고 XPI를 엽니다. YK 4.2.4 사용자는 자동 업데이트를 복원하려면 한 번 수동 설치해야 합니다.
4. PDF2zh 설정에 `http://127.0.0.1:8891`을 입력해 연결을 확인하고 한 페이지짜리 PDF를 우클릭해 대역 번역을 시험합니다. 온라인 서비스로 원문이 전송되며 요금이 발생할 수 있습니다.

![YK 화면 파일과 예시 데이터로 렌더링한 설정 화면입니다.](../docs/public/yk/settings.png)

*YK 화면 파일과 예시 데이터로 렌더링한 설정 화면입니다.*

[Windows / macOS / Linux](../docs/en/guide/installation.md) · [API & Server](../docs/en/guide/configuration.md) · [GitHub Issues](https://github.com/yankang104/zotero-pdf2zh/issues)

[YK · yankang104](https://github.com/yankang104/zotero-pdf2zh) · [Upstream · guaguastandup](https://github.com/guaguastandup/zotero-pdf2zh) · [AGPLv3](../LICENSE)
