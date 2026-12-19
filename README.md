# EVE Replay

EVE Online 전투를 OBS로 녹화하고, 영상·전투 로그·Discord 발화 구간을 로컬 [대시보드](http://127.0.0.1:8794/)에서 같은 타임라인으로 복기한다.

**다운로드**: [Windows x64 ZIP](https://github.com/park-csu/eve-replay/releases/latest/download/EVE-Replay-Windows-x64.zip) · [Linux x86_64 tar.gz](https://github.com/park-csu/eve-replay/releases/latest/download/EVE-Replay-Linux-x86_64.tar.gz) · [릴리스 / SHA-256](https://github.com/park-csu/eve-replay/releases/latest)

| 경로 | 역할 |
| --- | --- |
| [obs/](obs/README.md) | 영어 EVE Gamelog에서 전투를 감지해 리플레이와 본 녹화를 `Fight *.mkv`로 병합하는 OBS 플러그인 ([obs-fightrecorder 0.5.0](https://github.com/JesseSwale/obs-fightrecorder/tree/0.5.0) 기반, [LICENSE](obs/LICENSE)) |
| [legcord/](legcord/) | 허용한 Discord 음성 채널의 발화 상태를 로컬 서비스로 전송하는 Legcord 플러그인 |
| [review/](review/) | 녹화·전투 로그·발화 데이터를 수집하고 동기화하는 Python 백엔드 |
| [web/](web/) | 타임라인 복기용 React 대시보드 |

## 녹화와 병합

1. 영어 Gamelog에서 `combat` 또는 `has applied bonuses to`를 감지하면 본 녹화를 시작하고 리플레이 버퍼를 저장한다. 마지막 감지 후 기본 120초가 지나면 자동 녹화를 종료하며, 수동 녹화는 건드리지 않는다.
2. 리플레이와 본 녹화를 재인코딩 없이 이어 붙여 녹화 폴더에 `Fight YYYY-MM-DD HH-MM-SS.mkv`로 저장한다. (공유 인코더 환경에서는 경계에 짧은 중복 구간이 남을 수 있다.)
3. 기본값은 원본 파일 보존이다. 삭제를 켜도 병합본의 트랙별 디코더 설정과 패킷 개수·내용을 확인한 후에만 원본을 지운다. OBS가 녹화 파일을 분할하거나 두 영상의 디코더 설정이 다르면 병합을 건너뛰고 원본을 모두 남긴다. 한 편으로 복기하려면 OBS의 자동 파일 분할을 끈다. 병합 오류는 OBS 로그의 `[obs-fightrecorder]` 항목에서 확인한다.

## 설치와 시작

공통 준비 사항:
- **OBS Studio 33**: 녹화 형식 **MKV**(브라우저 재생은 H.264 + AAC 권장), **설정 → 출력 → 리플레이 버퍼** 활성화.
- **Legcord** (발화 기록 사용 시): Legcord 1.3.x를 한 번 실행해 설정 폴더 생성.
- 설치 전에 OBS와 Legcord를 완전히 종료한다.

### Windows x64

**ZIP 설치**: `EVE-Replay-Windows-x64.zip`을 계속 사용할 폴더에 풀고 `Install.cmd`를 실행한다. Python, FFmpeg/FFprobe, 웹 빌드가 포함되어 있으며 OBS와 Legcord는 별도 설치한다. 실행은 `Dashboard.cmd`, 중지는 `Stop.cmd`를 사용한다. (폴더를 옮기면 새 경로에서 다시 설치한다.)

**소스 설치**: Python 3.12+, uv, Node.js 24, FFmpeg/FFprobe, CMake 3.24+, Visual Studio 2022(C++ 데스크톱 개발 도구, Windows SDK)를 준비한 뒤 저장소 루트에서 실행한다.

```powershell
.\scripts\windows.cmd install --with-obs
```

- 기본 주소는 `http://127.0.0.1:8794/`다. `--tailscale`(원격 접속), `--no-autostart`, `--no-legcord` 옵션은 `Install.cmd`에서도 동일하게 쓸 수 있다.
- 소스 설치 시 실행은 `.\scripts\windows.cmd start --open`, 중지는 `.\scripts\windows.cmd stop`.
- OBS 33 플러그인 경로는 `%ProgramData%\obs-studio\plugins\obs-fightrecorder`다. 이미 플러그인이 있다면 `.\scripts\windows.cmd install`만 실행한다. 쓰기 권한이 필요하면 관리자 터미널에서 `.\scripts\windows.cmd obs`를 먼저 실행한 뒤 일반 사용자로 `.\scripts\windows.cmd install`을 실행한다.
- 포터블 OBS는 `EVE_OBS_HOME`(`config\obs-studio`), `EVE_OBS_PLUGINS`(`plugins`)로 경로를 지정한다.

### Linux (Flatpak)

systemd 사용자 세션, OBS Studio Flatpak, Python 3.12+, uv, FFmpeg/FFprobe가 필요하다. 발화 기록을 쓰려면 Legcord Flatpak을 설치한다.

**압축 파일 설치**: 계속 사용할 폴더에 풀고 실행한다.

```sh
tar -xzf EVE-Replay-Linux-x86_64.tar.gz
cd EVE-Replay-Linux-x86_64
./Install.sh
```

**소스 설치**: Node.js 24, CMake 3.24+, Ninja, C/C++17 컴파일러를 추가로 준비하고 저장소 루트에서 실행한다.

```sh
./scripts/install --with-obs
systemctl --user status eve-replay.service
```

- 대시보드와 Legcord만 갱신: `./scripts/install` / OBS 플러그인만 갱신: `./obs/build-aux/install-flatpak`
- Linux는 기본으로 Tailscale 접속을 시도한다. `--local-only`로 루프백 전용으로 제한할 수 있고, `--no-legcord`로 Legcord 설치를 건너뛸 수 있다.
- [OBS 플러그인 단독 파일](https://github.com/park-csu/eve-replay/releases/latest/download/obs-fightrecorder-Linux-x86_64.tar.gz)을 쓸 때는 OBS를 닫고 `obs-fightrecorder` 폴더를 `~/.var/app/com.obsproject.Studio/config/obs-studio/plugins/`에 복사한다.

### 설치 후 확인

1. OBS를 열고 **도구 → Fight Recorder**에서 Gamelog 경로, 리플레이 버퍼 상태, **Merge replay and recording**을 확인한다.
2. Legcord를 열고 대시보드 **Legcord 연결**에서 허용할 음성 채널을 선택한다.

포트나 경로를 바꿀 때는 환경 변수를 지정한다(재설치 시에도 동일하게 유지): `EVE_PORT`, `EVE_OBS_HOME`, `EVE_LEGCORD_HOME`, `EVE_RECORDINGS`(병합본), `EVE_ORIGINALS`(본 녹화), `EVE_GAMELOGS`, `EVE_REPLAY_HOME`.

## 복기

- **오디오**: 1번 트랙은 게임+Discord, 2번 트랙은 마이크.
- **DPS**: 직전 1·5·10·30초 구간의 가한/받은 피해 합계(초당 평균).
- **Tackle**: `S`(Warp Scrambler), `D`(Warp Disruptor). `↗`는 내가 시전, `↙`는 피격. 로그 특성상 성공 여부와 지속 시간은 표시하지 않는다.
- **Capacitor Warfare**: 1·5·10·30초 구간의 순 중화·노스페라투(GJ/s). 양수는 초록, 음수는 노랑.
- **필터**: 타임라인과 이벤트 목록 필터는 독립적으로 동작하며, **Pilot** 선택은 둘 다에 적용된다.
- **동기화**: 내부 시각은 UTC, 목록 표시는 KST다. Gamelog 정밀도는 1초이며, 로그와 영상이 어긋나면 **동기화**에서 오프셋을 조정한다.

| 조작 | 기능 |
| --- | --- |
| `Space`, `←` / `→` | 재생·정지, 5초 이동 |
| `Shift + ←` / `→` | 1초 이동 |
| `,` / `.` | 이전·다음 프레임 |
| `I` / `O`, `Esc` | 반복 시작·끝 지정, 반복 해제 |
| `R` | 현재 위치 앞뒤 5초 반복 전환 |
| `B` | 현재 시각에 북마크 추가 |
| 그래프 클릭 / 드래그 | 해당 시각으로 이동 |
| 확대 후 `Shift` + 드래그 | 보이는 구간 이동 |

드론 분류는 [EVE Static Data Export](https://developers.eveonline.com/static-data), 장비 아이콘은 [EVE Image Server](https://developers.eveonline.com/docs/services/image-server/)를 사용한다. EVE Online 및 게임 아이콘 © CCP Games.

## 발화 기록

1. 동의된 음성 채널에 참여한다.
2. 대시보드 오른쪽 위 **Legcord 연결**에서 동의 체크 후 **현재 채널 허용**을 누른다(채널 ID 사전 등록 가능).
3. 이후 해당 채널에서 녹화된 전투의 **발화 기록** 탭이나 타임라인에서 구간을 확인한다. **허용 해제**를 누르면 수집을 중단하고 미저장 구간을 비운다.

Legcord 플러그인이 [Shelter Flux API](https://shelter.uwu.network/reference)로 현재 채널의 발화 상태만 읽는다(별도 녹음·음성 인식 없음). 녹화와 겹친 구간만 SQLite에 저장하며, 과거 영상에는 소급 적용되지 않는다.

## 저장과 접속

- **데이터 경로**: Linux `~/.local/share/eve-replay`, Windows `%LOCALAPPDATA%\eve-replay` (`review.sqlite3`와 `media/` 캐시). 영상과 음성은 외부로 전송하지 않는다.
- **자동 스캔**: 완성된 `Fight *.mkv`를 약 4초마다 확인하며 OBS 녹화 중에는 처리를 미룬다. H.264/AAC는 재인코딩 없이 복사한다. 서비스 로그는 `journalctl --user -u eve-replay.service`(Linux) 또는 `%LOCALAPPDATA%\eve-replay\dashboard.log`(Windows)에서 확인한다.
- **원격 접속**: Tailscale 사용 시 로컬 `tailscaled` WhoIs로 본인 계정의 승인 기기만 허용한다(태그·공유 기기 차단).

## 검증과 패키징

전체 검사(의존성 설치, Python/웹/Legcord 테스트, 프런트엔드·OBS 플러그인 빌드 및 녹화·병합 테스트):
- Linux: `./scripts/check`
- Windows: `.\scripts\check-windows.cmd` (OBS 설치 경로가 다르면 `EVE_OBS_BIN`을 `bin\64bit`로 지정)

패키징:
- Linux: `./scripts/package-linux` → `dist/EVE-Replay-Linux-x86_64.tar.gz`
- Windows: `python scripts\package-windows.py` → `dist\EVE-Replay-Windows-x64.zip`

Linux 개별 검사:

```sh
.venv/bin/pytest -q
.venv/bin/ruff check review tests
npm --prefix web test
./obs/build-aux/install-flatpak --build-only
python3 obs/tests/flatpak-smoke.py
npm --prefix web run test:browser -- chromium
npm --prefix web run test:browser -- firefox
```

브라우저 검사는 실행 중인 서비스에 읽기 전용으로 붙는다. 경로를 바꿀 때는 `CHROMIUM_PATH`, `FIREFOX_PATH`, `EVE_URL`을 지정한다.

## 롤백

- **Windows**: Legcord 종료 후 `Rollback.cmd` 또는 `.\scripts\windows.cmd remove`.
- **Linux**: Legcord 종료 후 `./scripts/rollback`. 서비스만 제어하려면 `systemctl --user stop|start eve-replay`.

녹화 파일, 데이터베이스, OBS 플러그인은 보존된다. OBS 플러그인까지 지우려면 OBS를 닫고 `obs-fightrecorder` 폴더를 삭제한다([안내](obs/README.md#linux-with-obs-flatpak)).
