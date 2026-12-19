# EVE Replay

EVE Online 전투를 OBS로 녹화하고, [복기 대시보드](http://127.0.0.1:8794/)에서 영상과 전투 로그, Discord 발화 구간을 같은 타임라인으로 확인한다. 이 저장소 하나를 복제하면 필요한 소스가 모두 들어 있다.

**통합 설치 파일** · [Windows x64 ZIP](https://github.com/park-csu/eve-replay/releases/latest/download/EVE-Replay-Windows-x64.zip) · [Linux x86_64 tar.gz](https://github.com/park-csu/eve-replay/releases/latest/download/EVE-Replay-Linux-x86_64.tar.gz) · [릴리스와 SHA-256 체크섬](https://github.com/park-csu/eve-replay/releases/latest)

두 파일 모두 OBS 플러그인, Legcord 플러그인과 대시보드를 포함한다. [설치와 시작](#설치와-시작)에서 운영체제별 준비 사항을 확인한다.

| 경로 | 역할 |
| --- | --- |
| [obs/](obs/README.md) | Fight Recorder가 영어 EVE Gamelog에서 전투를 감지하고 리플레이와 본 녹화를 `Fight *.mkv`로 병합한다. |
| [legcord/](legcord/) | Discord 클라이언트 Legcord에서 사용자가 허용한 채널의 발화 상태를 로컬 서비스로 보낸다. |
| [review/](review/) | Python 서비스가 OBS 설정에서 녹화와 로그를 찾고, 발화 구간과 전투 이벤트를 영상에 맞춘다. |
| [web/](web/) | React 대시보드에서 녹화를 탐색하고 타임라인을 재생한다. |

OBS 플러그인은 [JesseSwale/obs-fightrecorder 0.5.0](https://github.com/JesseSwale/obs-fightrecorder/tree/0.5.0) 원본을 기반으로 한다. Git에 원본 이력과 태그 `obs/0.5.0`, [라이선스](obs/LICENSE)를 포함했다. Windows와 Linux가 [녹화 제어](obs/src/plugin-main.c)와 [병합](obs/src/concat.c) 코드를 함께 사용한다.

## 녹화와 병합

1. 영어 Gamelog에서 새 `combat` 또는 `has applied bonuses to` 문구를 감지하면 OBS 본 녹화를 시작하고 즉시 리플레이 버퍼 저장을 요청한다. 마지막 감지 후 기본 120초가 지나면 플러그인이 시작한 녹화를 종료한다. 수동 녹화는 그대로 둔다.
2. 저장된 리플레이 전체와 본 녹화 전체를 순서대로 복사한다. 원본처럼 각 트랙의 최대 PTS와 DTS에 각각 한 틱을 더해 다음 파일의 기준으로 쓴다. 재인코딩이나 중복 구간 잘라내기는 없다. 공유 인코더에서는 경계에 같은 장면이 남을 수 있다.
3. OBS가 MKV의 첫 프레임들에 DTS를 기록하지 않은 경우에만 해당 패킷의 누락을 막도록 시각을 보완한다. 병합이 끝나면 녹화 폴더에 `Fight 2026-12-19 14-09-28.mkv` 같은 이름으로 저장한다. 기존 결과를 덮어쓰지 않으며 기본값은 원본 두 파일 보존이다. 오류가 나면 OBS 로그의 `[obs-fightrecorder]` 메시지를 확인한다.

## 설치와 시작

두 OS에서 OBS Studio 33의 장면과 녹화 폴더를 지정한다. 대시보드는 `Fight *.mkv`를 인식한다. 녹화 형식을 **MKV**로 설정하고 브라우저 재생에는 H.264와 AAC를 권장한다. **설정 → 출력 → 리플레이 버퍼**를 켠다. Legcord 발화 기록을 사용하려면 Legcord 1.3.x를 한 번 실행해 설정을 만든다. 설치 전에 OBS와 Legcord를 완전히 종료한다.

### Windows x64

**ZIP으로 설치**할 때는 `EVE-Replay-Windows-x64.zip`을 계속 사용할 사용자 폴더에 풀고 `Install.cmd`를 실행한다. OBS 플러그인, Legcord 플러그인, 대시보드가 함께 설치된다. ZIP에 [Python 3.14.11](https://www.python.org/downloads/release/python-31411/), [FFmpeg와 FFprobe](https://www.gyan.dev/ffmpeg/builds/), 웹 빌드가 들어 있다. OBS와 Legcord는 별도로 설치한다. 로그인 시 대시보드가 이 폴더에서 실행되므로 폴더를 옮기면 새 경로에서 설치를 다시 실행한다.

**Git에서 설치**할 때는 Python 3.12 이상, uv, Node.js 24와 npm, FFmpeg와 FFprobe, CMake 3.24 이상, Visual Studio 2022의 C++ 데스크톱 개발 도구와 Windows SDK를 준비한다. 저장소 루트에서 실행한다.

```powershell
.\scripts\windows.cmd install --with-obs
```

- 기본 접속 주소는 [로컬 대시보드](http://127.0.0.1:8794/)다. `--tailscale`은 원격 접속을 켠다. `--no-autostart`는 로그인 시 실행을 끄고 `--no-legcord`는 Legcord 설치를 건너뛴다. 설치 옵션은 `.\Install.cmd --no-legcord`처럼 ZIP에서도 쓸 수 있다.
- 이미 OBS 플러그인이 있다면 `.\scripts\windows.cmd install`로 나머지 구성요소만 설치한다. 다른 설치본의 DLL을 자동으로 덮어쓰지 않는다. OBS 33의 [플러그인 경로](https://obsproject.com/kb/legacy-plugin-developer-info)는 `%ProgramData%\obs-studio\plugins\obs-fightrecorder`다. 쓰기 권한이 필요하면 관리자 터미널에서 `.\scripts\windows.cmd obs`만 실행하고 일반 사용자로 `.\scripts\windows.cmd install`을 실행한다.
- OBS 설정은 `%APPDATA%\obs-studio`에서, [Legcord 설정](https://github.com/Legcord/Legcord/blob/dev/src/common/flags.ts)은 `%APPDATA%\legcord`에서 읽는다. 포터블 OBS에서는 `EVE_OBS_HOME`을 `config\obs-studio` 폴더로, `EVE_OBS_PLUGINS`를 포터블 설치의 `plugins` 폴더로 지정한다.
- ZIP에서 `Dashboard.cmd`로 대시보드를 열고 `Stop.cmd`로 중지한다. 소스에서는 `.\scripts\windows.cmd start --open`과 `.\scripts\windows.cmd stop`을 사용한다.

### Linux Flatpak

systemd 사용자 세션에서 OBS Studio Flatpak, Python 3.12 이상, uv, FFmpeg와 FFprobe를 사용한다. 발화 기록을 쓰려면 Legcord Flatpak을 설치한다.

**통합 압축 파일로 설치**할 때는 계속 사용할 폴더에 압축을 풀고 아래 명령을 실행한다. OBS Studio 33.0.3 Flatpak과 Fedora x86_64에서 검증한 플러그인과 웹 빌드가 들어 있다. 첫 설치 시 uv가 잠금 파일에 지정된 Python 의존성을 내려받는다. 로그인 시 이 폴더에서 대시보드가 실행된다.

```sh
tar -xzf EVE-Replay-Linux-x86_64.tar.gz
cd EVE-Replay-Linux-x86_64
./Install.sh
```

**Git에서 설치**할 때는 Node.js 24와 npm도 준비한다. OBS 플러그인을 빌드하려면 CMake 3.24 이상, Ninja와 C/C++17 컴파일러가 필요하다. 저장소 루트에서 실행한다.

```sh
./scripts/install --with-obs
systemctl --user status eve-replay.service
```

- `./scripts/install`로 대시보드와 Legcord 플러그인만 갱신할 수 있다. OBS 플러그인만 갱신하려면 `./obs/build-aux/install-flatpak`을 실행한다.
- Linux에서는 Tailscale 접속을 기본으로 시도한다. `--local-only`를 붙이면 루프백에서만 접속할 수 있다. `--no-legcord`는 Legcord 설정을 건드리지 않는다. 두 옵션은 `./Install.sh --local-only --no-legcord`처럼 함께 쓸 수 있다.
- [Linux용 OBS 플러그인 단독 파일](https://github.com/park-csu/eve-replay/releases/latest/download/obs-fightrecorder-Linux-x86_64.tar.gz)을 받았다면 OBS를 종료하고 `obs-fightrecorder` 폴더를 `~/.var/app/com.obsproject.Studio/config/obs-studio/plugins/` 아래에 복사한다.

### 설치 후 확인

OBS를 다시 열고 **도구 → Fight Recorder**에서 게임 로그 경로, 리플레이 버퍼 상태와 **Merge replay and recording**을 확인한다. Legcord를 다시 열고 대시보드의 **Legcord 연결**에서 허용할 채널을 선택한다.

포트는 `EVE_PORT`로 변경한다. 경로는 OBS 활성 프로필과 Fight Recorder 설정을 기준으로 정한다. 필요하면 `EVE_OBS_HOME`, `EVE_LEGCORD_HOME`, `EVE_RECORDINGS`(병합본), `EVE_ORIGINALS`(본 녹화), `EVE_GAMELOGS`, `EVE_REPLAY_HOME`을 절대 경로로 지정한다. 경로나 포트를 바꿨다면 재설치 시에도 동일하게 지정한다.

## 복기

세션 탐색 화면은 [Insights Capture](https://insights.gg/)와 [Medal](https://medal.tv/changelog)을 참고했다.

**라이브러리**에서 녹화를 고르면 0초부터 열린다. 16:9 영상창에 원본 전체를 표시한다. 재생 속도 옆 자르기 아이콘으로 창을 채울 수 있다. 1920×1200 원본을 채우면 위아래 일부가 잘린다. 6트랙과 2트랙 모두 1번은 게임과 Discord, 2번은 마이크로 재생한다.

영상 오른쪽의 사이드바는 상단 오른쪽 버튼으로 접거나 펼친다. 좁은 화면에서는 타임라인 아래에 표시된다.

- 사이드바의 **이벤트** 탭과 하단 타임라인에는 각각 독립된 **필터**가 있다. 처음에는 모두 선택되어 있고, 선택한 종류의 수가 버튼에 표시된다. 팝업 밖을 누르거나 `Esc`로 닫아도 선택이 유지된다. 이벤트 필터를 모두 해제하면 목록이 비고 **전체**를 누르면 모든 종류가 다시 선택된다.
- **Drone Hit / Drone Miss**는 로그의 무기 이름으로 판별한다. **Gun Hit / Gun Miss**에는 미사일을 포함한 나머지 공격을 표시한다. 같은 틱에 같은 캐릭터가 같은 대상과 모듈로 기록한 공격은 결과별로 묶어 횟수와 피해 합계를 표시한다. 팝업에서 각 항목 옆 숫자는 해당 이벤트의 행 수다.
- **Tackle** 한 줄에서 보라색 **S**는 Warp Scrambler, 하늘색 **D**는 Warp Disruptor 시도를 나타낸다. DPS와 마찬가지로 청록색 ↗은 내가 시도한 경우, 빨간색 ↙은 상대가 나에게 시도한 경우다. 두 방향이 겹치면 화살표가 모두 보인다. 방향을 알 수 없으면 화살표를 생략한다.
- 두 종류가 겹치면 **S**를 우선 표시하며, 누르면 Warp Scrambler 시각으로 이동한다. 글자 위에 마우스를 올리면 장비 아이콘과 전체 이름, 묶인 기록의 종류별 건수가 보인다. 숫자가 붙은 글자를 누르면 목록에서 개별 기록을 고를 수 있다. 필터에서 두 종류를 각각 켜고 끌 수 있다. 로그만으로는 성공 여부나 지속 시간을 알 수 없다.
- **Capacitor Warfare**는 DPS와 같은 1·5·10·30초 구간의 순값을 GJ/s로 표시한다. 상대에게 가한 중화량과 Energy Nosferatu로 회수한 양을 더하고, 받은 중화량과 Energy Nosferatu로 잃은 양을 뺀 뒤 구간 길이로 나눈다. 양수는 초록색, 음수는 노란색으로 표시한다. 이벤트 목록에는 원문의 GJ 부호와 개별 장비 이름이 남는다.
- 타임라인 필터에서 이 세 종류를 모두 해제해도 DPS와 발화 기록은 유지된다. **Pilot** 선택은 타임라인과 이벤트 목록에 함께 적용된다.
- 선택한 종류와 Pilot에 해당하는 기록 중 영상과 가장 가까운 시각의 행을 모두 강조한다. 거리가 같으면 앞선 시각을 선택한다. 시각 아래의 초 단위 차이는 앞으로 나올 이벤트에 `+`, 이미 지난 이벤트에 `-`로 표시한다.
- 이벤트를 누르면 영상이 해당 시각으로 이동한다. 좌우 화살표로 이전·다음 이벤트를 찾는다. 목록을 직접 스크롤하면 자동 추적이 멈춘다. 오른쪽의 초점 아이콘을 누르면 재생 위치로 돌아간다.

Drone 이름은 [EVE Static Data Export](https://developers.eveonline.com/static-data)의 Combat Drone 및 Hybrid Drone 그룹에서 가져왔다. 장비 아이콘은 [EVE Image Server](https://developers.eveonline.com/docs/services/image-server/)에서 가져와 로컬에 저장한다. 해당 장비의 이미지가 없으면 분류별 대표 아이콘을 쓴다. EVE Online 및 게임 아이콘 © CCP Games.

| 조작 | 기능 |
| --- | --- |
| Space, ← / → | 재생·정지, 5초 이동 |
| Shift + ← / → | 1초 이동 |
| 쉼표 / 마침표 | 이전·다음 프레임 |
| I / O, Esc | 반복 시작·끝 지정, 반복 해제 |
| R | 현재 위치 앞뒤 5초 반복 전환 |
| B | 현재 시각에 북마크 추가 |
| 그래프 클릭 또는 드래그 | 해당 시각으로 이동 |
| 확대 후 Shift + 드래그 | 보이는 구간 이동 |

가한 DPS와 받은 DPS는 선택한 직전 1·5·10·30초 동안 로그에 기록된 피해 합계를 해당 초 수로 나눈 값이다. 두 그래프가 같은 세로 눈금을 쓴다. 같은 틱의 동일한 드론 공격 다섯 줄은 모두 더한다. 여러 클라이언트가 기록한 줄도 그대로 표시하므로 Pilot 필터로 범위를 좁힐 수 있다. 로그에서 확인할 수 없는 함선·모듈은 비워 둔다. 시스템 이름은 해당 로그의 최근 이동 목적지다.

내부 시각은 UTC, 재생 위치는 밀리초, 목록 시각은 KST다. Gamelog의 원본 정밀도는 1초다. OBS 종료 요청 시각과 영상 길이로 시작 시각을 추정하고, 본 녹화 첫 패킷과 병합본을 대조해 Replay 길이와 첫 키프레임 대기를 구한다. 대조할 수 없으면 길이 차이나 파일 시각을 쓴다. 절전 감지는 서비스가 실행 중일 때 작동한다. **동기화**에서 각 영상의 기준과 추정치를 확인한다. 로그가 영상보다 1초 빠르면 로그 오프셋을 +1초로 설정한다. 밀리초 표시는 실제 동기화 정확도를 보장하지 않는다.

## 발화 기록

1. 동의가 있는 음성 채널에 직접 참여한다.
2. 화면 오른쪽 위의 **Legcord 연결** 버튼에서 현재 채널을 확인하고 동의 항목을 체크한 뒤 **현재 채널 허용**을 누른다. 채널 ID로 미리 등록할 수도 있다.
3. 허용 채널에서 새로 녹화한 전투를 열고 **발화 기록** 탭 또는 발화 구간을 클릭한다. **허용 해제**는 해당 채널의 수집을 중단하고 저장 전 발화도 비운다.

Legcord 1.3.0의 렌더러 플러그인이 [Shelter Flux API](https://shelter.uwu.network/reference)로 현재 채널의 발화 상태를 읽는다. 봇·계정 조작·Discord 인증 정보·추가 녹음·음성 인식을 사용하지 않는다. 플러그인 연결 확인용 키는 로컬에서 별도로 만든다. 허용 채널에서 사용자 ID와 당시 닉네임, 본인 여부, 채널 및 발화 구간만 취급한다. 같은 사람이 350ms 안에 다시 말하면 구간을 합치고 퇴장과 연결 단절은 경계로 둔다.

영상 등록 전에는 발화를 메모리에만 둔다. 녹화 전 버퍼와 병합 대기를 포함해 녹화와 겹친 부분만 SQLite에 저장한다. 서비스 재시작 시 아직 저장되지 않은 발화는 사라진다. 과거 영상에는 발화를 생성하지 않는다.

## 저장과 접속

- Linux는 `~/.local/share/eve-replay`, Windows는 `%LOCALAPPDATA%\eve-replay`의 `review.sqlite3`에 전투 로그, 발화, 북마크, 메모, 즐겨찾기와 보정값을 저장한다. WAL을 사용한다. `media/`는 스트림 복사한 MP4·M4A와 실제 프레임 썸네일 캐시다. 동영상과 음성을 외부로 보내지 않는다.
- 완성된 병합본을 약 4초마다 확인한다. OBS 녹화 중에는 새 미디어 처리를 미룬다. H.264와 AAC는 재인코딩 없이 복사한다. 비어 있는 목록이나 처리 오류는 **연결 및 설정 → 다시 검색**에서 확인한다. 서비스 로그는 Linux의 `journalctl --user -u eve-replay.service` 또는 Windows의 `%LOCALAPPDATA%\eve-replay\dashboard.log`에서 확인한다.
- Tailscale 주소는 **연결 및 설정**에 표시된다. 루프백과 검증한 Tailscale 주소에만 바인딩한다. Linux는 네트워크 장치도 제한한다. 원격 접속은 로컬 tailscaled의 WhoIs로 실제 연결 상대가 첫 실행 시 저장한 본인 계정의 승인 기기인지 검사한다. [태그 기기](https://tailscale.com/docs/features/tags)와 공유 기기, 확인 불가 기기는 차단한다. Serve와 Funnel을 새로 구성하지 않는다. 로컬 루프백은 이 PC의 사용자와 프로세스를 신뢰한다.

## 검증

Linux는 `./scripts/check`, Windows는 `.\scripts\check-windows.cmd`를 실행한다. Windows에서 OBS 설치 경로가 다르면 `EVE_OBS_BIN`을 `bin\64bit` 폴더로 지정한다. 두 명령은 잠금 파일에 맞게 의존성을 설치하고 Python 검사, 웹·Legcord 테스트, 프런트엔드 빌드, 해당 OS의 OBS 플러그인 빌드와 녹화·병합 테스트를 실행한다. 서비스와 플러그인을 설치하거나 재시작하지 않는다.

Windows에서 `python scripts\package-windows.py`를 실행하면 `dist\EVE-Replay-Windows-x64.zip`을 만든다. Linux에서는 `./scripts/package-linux`가 현재 Git 커밋의 소스를 별도 폴더에서 빌드해 `dist/EVE-Replay-Linux-x86_64.tar.gz`를 만든다. Linux 개별 검사와 추가 테스트는 다음과 같다.

```sh
.venv/bin/pytest -q
.venv/bin/ruff check review tests
npm --prefix web test
./obs/build-aux/install-flatpak --build-only
python3 obs/tests/flatpak-smoke.py
npm --prefix web run test:browser -- chromium
npm --prefix web run test:browser -- firefox
```

OBS 녹화 검사는 빌드 후 별도 Sway 세션과 임시 OBS 프로필에서 테스트 장면을 녹화한다. 브라우저 검사는 완성된 영상이 있는 실행 중인 서비스에서 읽기 전용으로 동작한다. Chromium 기본 경로는 `/usr/bin/chromium-browser`다. Firefox는 Playwright용 빌드를 쓴다. 필요한 경우 `CHROMIUM_PATH`, `FIREFOX_PATH`, `EVE_URL`을 지정한다.

## 롤백

Windows에서는 Legcord를 종료하고 ZIP의 `Rollback.cmd` 또는 `.\scripts\windows.cmd remove`를 실행한다. 자동 시작과 Legcord 플러그인을 제거한다. 녹화와 데이터베이스를 보존한다. OBS 플러그인까지 지우려면 OBS를 닫고 이 저장소로 설치한 `obs-fightrecorder` 플러그인 폴더만 삭제한다.

Linux에서는 Legcord를 종료하고 설치 폴더에서 `./scripts/rollback`을 실행한 뒤 Legcord를 다시 연다. 사용자 서비스와 Legcord 플러그인을 제거하고 기존 활성화 설정을 복원한다. 원본, 데이터베이스와 캐시는 보존한다. OBS 플러그인은 그대로 남는다. 필요하면 [Fight Recorder 제거 안내](obs/README.md#linux-with-obs-flatpak)를 따른다.

서비스를 잠시 중지하려면 `systemctl --user stop eve-replay`를, 다시 시작하려면 `systemctl --user start eve-replay`를 사용한다.
