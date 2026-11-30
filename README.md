# 애플 Page 결과물 모음집 (EPUB 담벼락)

EPUB 파일을 패들렛처럼 카드로 붙여 두고, 애플 기기가 아니어도 브라우저에서 책장을 넘기며 읽는 웹 페이지입니다.

- 사이트: https://klimbim12.github.io/epub-wall/
- 지원: 일반(흐르는) EPUB, 애플 Pages에서 내보낸 고정 쪽 EPUB, 영상·소리, 읽어주기(미디어 오버레이)
- 넘기기: 손가락으로 밀기, 화면 양쪽 누르기, 키보드 ←/→
- 보기 설정: 글자 크기, 바탕/고딕, 종이 색, 한 쪽씩/두 쪽 펼침, 전체화면

## 공개 책장 (지금 쓰는 방식)
- 누구나 로그인 없이 책장을 보고 읽을 수 있습니다. 책을 붙이고 떼는 건 주인만 할 수 있습니다.
- 책 파일은 웹디스크 같은 곳에 두고, 담벼락에는 **링크**만 붙입니다. 목록은 `shelf.json`, 표지는 `covers/`에 저장됩니다.
- 원본 링크는 화면에 나오지 않게 뒤집어 저장하고, 그림·영상의 저장 메뉴를 막아 두었습니다. (웹에서 보여 주는 이상 완전한 다운로드 차단은 불가능합니다.)
- 링크의 서버가 다른 사이트의 접근(CORS)을 허용해야 합니다.

### 주인으로 관리하기
1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token
2. Repository access: **Only select repositories → epub-wall**, Permissions → **Contents: Read and write**
3. 담벼락 주소 뒤에 `#admin`을 붙여 열고 토큰을 넣기 (토큰은 그 기기에만 저장)

## 저장 방식
- **원드라이브 모드** (`index.html`의 `MSCFG.clientId`에 값을 넣으면 켜짐): 마이크로소프트 계정으로 로그인하면 책이 원드라이브의 `앱/epub-wall` 전용 폴더에 보관되고, 읽던 위치도 함께 저장되어 어느 기기에서든 같은 책장이 보입니다. 권한은 `Files.ReadWrite.AppFolder`(이 앱 전용 폴더만)만 씁니다. 원드라이브 앱으로 그 폴더에 EPUB을 직접 넣어도 담벼락에 나타납니다.
- **구글 드라이브 모드** (`GCFG`에 값을 넣으면 켜짐): 내 드라이브의 `EPUB 담벼락` 폴더 사용, `drive.file` 권한.
- **브라우저 모드** (아무 값도 없을 때): 올린 책이 그 기기의 브라우저 안(IndexedDB)에만 저장됩니다.
- 아이클라우드는 `+` 버튼 → 파일 앱 → iCloud Drive에서 고르면 됩니다.

### 원드라이브 앱 등록
1. https://entra.microsoft.com (또는 Azure Portal) → 앱 등록 → 새 등록
2. 지원되는 계정 유형: **모든 조직 디렉터리의 계정 및 개인 Microsoft 계정** (M365 학교·회사 계정도 로그인 가능)
3. 리디렉션 URI: 플랫폼 **단일 페이지 애플리케이션(SPA)**, `https://klimbim12.github.io/epub-wall/`
4. 만들어진 **애플리케이션(클라이언트) ID**를 `MSCFG.clientId`에 넣기
