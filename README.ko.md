# EVE Replay

[English](README.md) | 한국어

내 PC(`127.0.0.1`)에서만 도는 EVE Online 전투 복기 도구입니다. OBS 전투 녹화, 1초 단위 Gamelog, Discord 발화 구간을 `http://127.0.0.1:8794` 타임라인 하나에서 함께 봅니다.

**다운로드**: [Windows x64 ZIP](https://github.com/park-csu/eve-replay/releases/latest/download/EVE-Replay-Windows-x64.zip) · [Linux x86_64 tar.gz](https://github.com/park-csu/eve-replay/releases/latest/download/EVE-Replay-Linux-x86_64.tar.gz) · [릴리스 / SHA-256](https://github.com/park-csu/eve-replay/releases/latest)

## 빠른 시작

### 1. OBS (및 Legcord) 준비
- **OBS Studio 33**: 녹화 형식을 **MKV**(브라우저 재생은 H.264 + AAC 권장)로 두고, **설정 → 출력 → 리플레이 버퍼**를 켠 뒤 자동 파일 분할은 끕니다.
- **Legcord 1.3.x** *(선택, 음성 발화 표시용)*: 설정 폴더가 생기도록 한 번 실행해 둡니다.
- 설치 전 OBS와 Legcord를 완전히 종료합니다.

### 2. 설치 및 실행

**Windows x64 (ZIP)**
1. `EVE-Replay-Windows-x64.zip`을 계속 쓸 폴더에 풉니다(Python, FFmpeg/FFprobe, 웹 빌드 포함).
2. `Install.cmd`를 실행합니다.
3. 실행은 `Dashboard.cmd`, 중지는 `Stop.cmd`, 제거는 `Rollback.cmd`를 씁니다.

**Linux Flatpak (tar.gz)**
OBS Studio Flatpak, systemd 사용자 세션, `uv`, `ffmpeg`, `ffprobe`가 필요합니다(발화 기록 시 Legcord Flatpak 추가).

```sh
tar -xzf EVE-Replay-Linux-x86_64.tar.gz
cd EVE-Replay-Linux-x86_64
./Install.sh
```

공통 옵션: `--no-legcord`(Legcord 플러그인 생략). Windows는 `--no-autostart`도 지원합니다.

### 3. 확인
1. OBS를 열고 **도구 → Fight Recorder**에서 Gamelog 경로, 리플레이 버퍼, **Merge replay and recording**을 확인합니다.
2. `http://127.0.0.1:8794`를 엽니다. Legcord로 음성 채널에 들어가면 발화 구간이 자동 기록됩니다(오른쪽 위 **연결 및 설정**에서 상태 확인).

## 동작 방식
- **녹화·병합 (`obs/`)**: 영어 EVE Gamelog에서 `combat` 또는 `has applied bonuses to`를 감지하면 본 녹화를 시작하고 리플레이 버퍼를 저장합니다. 마지막 교전 후 120초가 지나면 자동 녹화를 멈추고(수동 녹화는 유지), 재인코딩 없이 `Fight YYYY-MM-DD HH-MM-SS.mkv`로 이어 붙입니다. 기본값은 원본 보존입니다.
- **자동 색인 (`review/`)**: 약 4초마다 완성된 `Fight *.mkv`를 확인해(OBS 녹화 중에는 대기) H.264/AAC를 재인코딩 없이 로컬 캐시로 복사합니다. 데이터는 `~/.local/share/eve-replay`(Linux) 또는 `%LOCALAPPDATA%\eve-replay`(Windows)에 저장됩니다.
- **복기 (`web/`)**:
  - **오디오**: 1번 트랙 게임+Discord, 2번 트랙 마이크.
  - **그래프·이벤트**: 1/5/10/30초 가한·받은 DPS, Tackle(`S` Warp Scrambler / `D` Warp Disruptor, `↗` 시전 / `↙` 피격), 순 Capacitor Warfare(GJ/s), Pilot 필터.
  - **동기화**: Gamelog 정밀도는 1초입니다(내부 UTC, 표시 KST). 영상과 어긋나면 **동기화**에서 ±1초 단위로 맞춥니다.

## 영상에 메모 남기기

**메모 추가** 또는 `B`를 누르면 영상이 멈춥니다. 그 화면 위에 자유선, 직선, 화살표, 원, 타원, 직사각형을 그리거나 텍스트를 넣으세요. 색은 다섯 가지입니다. 선과 도형은 **실선** 또는 **점선**을 고르고 **두께**를 1~20으로 조절할 수 있습니다. 지우개는 닿은 선이나 도형, 텍스트를 통째로 지웁니다.

타임라인이나 **메모** 탭에서 메모를 누르면 영상이 해당 시점에서 멈추고 그림이 표시됩니다. 연필 버튼으로 수정할 수 있고, 재생하면 그림이 사라집니다. **이미지 복사**와 **PNG 저장**은 그림을 포함한 영상 한 장을 원본 해상도로 내보냅니다.

그림은 한 획을 마칠 때마다, 글은 입력할 때마다 자동 저장됩니다. 지우기와 실행 취소·다시 실행도 바로 반영됩니다. **완료**나 `Esc`로 편집을 닫아도 변경 내용은 남습니다. 전투 전체의 **복기 메모**도 입력할 때마다 저장됩니다.

## 단축키

| 조작 | 기능 |
| --- | --- |
| `Space`, `←` / `→` | 재생·정지, ±5초 이동 |
| `Shift + ←` / `→` | ±1초 이동 |
| `,` / `.` | 이전·다음 프레임 |
| `I` / `O`, `Esc` | 반복 시작·끝 지정, 반복 해제 |
| `R` | 현재 위치 앞뒤 5초 반복 전환 |
| `B` | 현재 화면에 메모 추가 |
| `Ctrl + Z` / `Ctrl + Y` 또는 `Ctrl + Shift + Z` | 그리기 실행 취소 / 다시 실행 |
| `Esc` (메모 편집 중) | 입력 중인 그림 텍스트를 취소하거나 메모 편집 닫기 |
| 타임라인 클릭 / 드래그 | 해당 시각으로 이동 |
| 확대 후 `Shift` + 드래그 | 보이는 구간 이동 |

## 소스에서 설치

**Windows x64** — Python 3.12+, `uv`, Node.js 24, FFmpeg/FFprobe, CMake 3.24+, Visual Studio 2022(C++ 데스크톱 개발 도구 + Windows SDK) 필요:

```powershell
.\scripts\windows.cmd install --with-obs
```

- 실행 / 중지 / 제거: `.\scripts\windows.cmd start --open`, `stop`, `remove`
- `%ProgramData%\obs-studio\plugins` 쓰기 권한이 필요하면 관리자 터미널에서 `.\scripts\windows.cmd obs`를 먼저 실행한 뒤 일반 터미널에서 `.\scripts\windows.cmd install`을 실행합니다.

**Linux Flatpak** — Python 3.12+, `uv`, Node.js 24, FFmpeg/FFprobe, CMake 3.24+, Ninja, C/C++17 컴파일러 필요:

```sh
./scripts/install --with-obs
systemctl --user status eve-replay.service
```

- 대시보드·Legcord만 갱신: `./scripts/install`
- OBS 플러그인만 갱신: `./obs/build-aux/install-flatpak`
- 서비스 제어: `systemctl --user start|stop|restart eve-replay`

## 설정, 로그, 제거

- **환경 변수** *(재설치 시에도 동일하게 지정)*: `EVE_PORT`(기본 `8794`), `EVE_OBS_HOME`, `EVE_OBS_PLUGINS`(Windows 포터블 OBS), `EVE_LEGCORD_HOME`, `EVE_RECORDINGS`, `EVE_ORIGINALS`, `EVE_GAMELOGS`, `EVE_REPLAY_HOME`
- **로그 확인**: `journalctl --user -u eve-replay.service`(Linux), `%LOCALAPPDATA%\eve-replay\dashboard.log`(Windows), OBS **도움말 → 로그 파일**(`[obs-fightrecorder]`)
- **제거**: Legcord 종료 후 `Rollback.cmd` / `.\scripts\windows.cmd remove`(Windows) 또는 `./scripts/rollback`(Linux). 녹화 파일, DB, OBS 플러그인은 남습니다. OBS 플러그인까지 지우려면 OBS 종료 후 `obs-fightrecorder` 폴더를 삭제하세요([obs/README.md](obs/README.md)).

## 개발 및 패키징

| 경로 | 역할 |
| --- | --- |
| [obs/](obs/README.md) | OBS Fight Recorder C/C++ 플러그인 ([obs-fightrecorder 0.5.0](https://github.com/JesseSwale/obs-fightrecorder/tree/0.5.0) 기반, [LICENSE](obs/LICENSE)) |
| [legcord/](legcord/) | [Shelter Flux API](https://shelter.uwu.network/reference)로 발화 상태를 전송하는 Legcord 플러그인 |
| [review/](review/) | Python(`aiohttp` + SQLite) 색인기, 로그 파서, 로컬 서버, 설치기 |
| [web/](web/) | React + TypeScript 타임라인 UI |

```sh
# 전체 검사 (의존성, Python, 웹, OBS 플러그인 빌드·병합 테스트)
./scripts/check                   # Linux
.\scripts\check-windows.cmd       # Windows (OBS 경로가 다르면 EVE_OBS_BIN을 bin\64bit로 지정)

# 빠른 검사
.venv/bin/pytest -q && .venv/bin/ruff check review tests
npm --prefix web test && npm --prefix web run build

# 릴리스 아카이브 생성 -> dist/
./scripts/package-linux
python scripts\package-windows.py
```

드론 분류는 [EVE Static Data Export](https://developers.eveonline.com/static-data), 장비 아이콘은 [EVE Image Server](https://developers.eveonline.com/docs/services/image-server/)를 사용합니다. EVE Online 및 게임 아이콘 © CCP Games.
