# Stream Render Engine

用浏览器远程操作 Windows 上的 Unreal Engine 场景。平台负责启动和监控 UE、建立 Pixel Streaming 2 会话、按网络和 GPU 负载调整画面，并在无人观看时回收渲染实例。局域网可以独立运行，公网访问可加装 Debian 网关。

**Self-hosted UE Pixel Streaming with a Windows supervisor, a browser player and an optional Linux gateway.** The source includes a procedural UE 5.8 sample. Bring your own licensed Unreal Engine installation.

**分模块许可** · UE 示例与接入代码采用 MIT；独立平台自研代码采用 AGPL-3.0-only，也可另行协商商业授权。[查看适用范围](#授权与商用)

## 示例能做什么

`StreamDemo` 用引擎自带的立方体和两盏灯生成一组建筑体块。浏览器可环绕、暂停、转向、拉近、拉远及复位。页面显示视频尺寸、帧率和接收码率，可导出本次连接的采样记录。

| 组件 | 主要功能 |
| --- | --- |
| [Windows 服务](Platform/Product) | 实例调度、会话票据、显存和内存监控、故障保护、自动恢复与休眠 |
| [桌面管理器](Platform/DesktopConsole) | 便携运行、安装常驻服务、配置网络和并发、诊断及回滚 |
| [UE 示例](Example) | Pixel Streaming 2、游戏线程心跳、动态分辨率、TSR 与相机指令 |
| [浏览器播放器](Source/Dashboard) | WebRTC、重连、访问码、统计、可回退的 WebGL2 FSR 1.0 |
| [Linux 网关](Source/LinuxGateway) | HTTPS、Windows 主动连接的隧道、TURN、长期访问码和限时分享 |

## 从源码运行

在一台独立的 Windows x64 开发机上准备：

- UE **5.8** 安装版（含 Pixel Streaming 2）、匹配的 Visual Studio C++ 游戏开发工具和 Windows SDK。
- Node.js **22.14.0** 官方发行版（`node.exe` 同目录需有 `LICENSE`）、npm、Go 1.26 或更高版本、.NET Framework 4.8、PowerShell。首次构建需要下载依赖和 Electron。
- 支持 DX12 及硬件视频编码的 GPU、驱动和 VC++ x64 运行库。建议先使用 NVIDIA GPU 验证示例的 H.264 编码配置。浏览器使用近期版本的 Chrome 或 Edge。

在仓库根目录打开 PowerShell，把 `-EngineRoot` 改为本机 UE 安装路径：

```powershell
npm.cmd ci --prefix Platform --no-audit --no-fund
node Source/Dashboard/build.cjs
.\Scripts\package-demo.ps1 -EngineRoot 'C:\Program Files\Epic Games\UE_5.8'
```

1. 构建完成后，运行 `Build\WindowsServer\渲染服务管理器.exe`。默认使用便携模式，首次需手动点击“启动渲染”。已有同名服务或便携后台的电脑请改用独立环境，防止端口、服务和配置冲突。
2. 等待 UE 就绪，点击“预览看板”或访问 `http://127.0.0.1:8920/`。点击“暂停”后用“左转”确认视频和输入均正常。播放器依赖同源会话 API，直接打开 HTML 无法出流。
3. 示例默认只监听本机，最多四位观众共享一个视角，任一观众的操作会改变所有人的画面。需要独立视角时，在管理器中选择独享并先测量单实例资源峰值。人数上限不代表硬件可承载的实例数。
4. 要供同网段访问，配置受信任的网卡、访问码和防火墙，再使用管理器生成的分享地址。公网访问请先读 [安全说明](SECURITY.md)。

再次打包时用 `-Output Build\WindowsServer2` 指定新目录。构建脚本不覆盖已有输出。首次 Cook 可能需要较长时间和额外磁盘空间。

## 接入自己的项目

编辑 [project.json](Source/Dashboard/project.json)，替换项目名称、版本、`executable` 和 `workDir`。示例 `map` 留空，使用游戏默认地图；自定义关卡可填写 `/Game/Maps/MyLevel` 并确保它已 Cook。此清单用于初始化，已有部署优先读取保存的设置。

- **已有 Pixel Streaming 2 项目**：没有接入 `FTwinRuntime` 时，将 `project.health`、`settings.render.autoResolution`、`settings.render.autoBitrate` 都设为 `false`。按显卡和引擎版本决定是否保留 `nvencD3D12UsesCUDA`。示例按钮需要项目实现相应的消息处理。
- **需要自动输出**：参考 [模块启动](Example/Source/StreamDemo/StreamDemo.cpp)、[游戏模式](Example/Source/StreamDemo/StreamDemoMode.cpp) 与 [运行时](Example/Source/StreamDemo/TwinRuntime.cpp)。初始化时调用 `Begin()`，每帧在游戏线程调用 `Tick(场景已就绪)`，运动时调用 `CameraMoved()`。服务通过 `-TwinHealth` 提供进程专属的状态路径，并检查 PID、就绪状态和 `outputProtocol: 1`。
- **自定义交互**：浏览器用 `Link.command()` 经数据通道发送 `{v:1, op, id}`。示例只处理有限的相机操作。新操作应验证参数、限制频率和权限，保持远程控制台命令禁用。

将自己的 Win64 Shipping 包按标准 UE 目录结构导出，启用 Pak 和 IoStore。把包含 `Engine` 和项目子目录的 `Windows` 目录传给：

```powershell
node Scripts/stage-windows.cjs 'D:\Builds\MyGame\Windows' 'Build\MyServer'
```

## 可选网关

用 Python 3.11+ 和 npm 在构建机执行：

```sh
python Source/LinuxGateway/build.py --out Build/LinuxGateway
```

将整个输出目录传至授权的 Debian 12 x86-64 主机，按[部署说明](Source/LinuxGateway/部署说明.md)配置域名、TLS、TURN 和一次性配对。示例域名及地址仅用于说明。保留运行依赖的 SHA-256 校验；执行安装前检查系统改动和端口范围。

## 测试与技术说明

安装 `Platform` 依赖后即可运行核心测试，无需安装 UE 或启动服务。确保 OpenSSL 在 PATH 中，或将 `OPENSSL` 设为其可执行文件路径。

```powershell
node Scripts/test.cjs
node Platform/node_modules/typescript/bin/tsc -p Platform/DesktopConsole/tsconfig.json
go -C Platform/Product/Relay test -mod=readonly ./...
```

可选浏览器测试使用本机 Chrome 和 `playwright-core`，请求在测试中拦截：

```powershell
npm.cmd install --prefix Build/Checks --no-save playwright-core@1.66.1
$env:NODE_PATH = "$PWD\Build\Checks\node_modules"
node Source/Dashboard/build.cjs
node Tests/player-smoke.cjs
node Tests/dashboard-enhance.cjs
```

参见[设计与验证清单](CHECKLIST.md)与[本地帮助源码](Platform/Product/Help/使用说明.html)。

## 授权与商用

本仓库按目录授权，**不是整库任选 MIT 或 AGPL**。完整范围见 [LICENSE](LICENSE)。

| 使用部分 | 适用许可 |
| --- | --- |
| `Example/` 的 UE 示例、C++ 接入层，以及 `Scripts/`、`Tests/` 等外围自研文件 | [MIT](LICENSES/MIT.txt) |
| `Platform/Product/`、`Platform/DesktopConsole/`、`Source/Dashboard/`、`Source/LinuxGateway/` 的自研部分 | [GNU AGPL v3，仅第 3 版](LICENSES/AGPL-3.0-only.txt)，或另行取得商业授权 |
| Epic Pixel Streaming Infrastructure、AMD FSR 适配文件及其他依赖 | [各自的原许可](THIRD_PARTY.md)，不因目录位置而变更 |
| Unreal Engine、引擎插件及资产 | 不随本仓库提供，须另行取得 [Epic 授权](https://www.unrealengine.com/eula/unreal) |

**只接入自己的 UE 工程？** 可以在保留 MIT 声明的前提下复用示例接入层。示例不链接平台模块，渲染进程通过命令行、心跳文件和 Pixel Streaming 与平台通信。请保持这一边界，不要把 AGPL 平台代码直接编译进 UE 模块。

**部署或交付平台？** AGPL 允许收费和商用。分发二进制或压缩后的播放器脚本时，须按第 4–6 条保留声明并按适用方式提供对应版本的完整源代码（含必要构建脚本）。修改平台后向用户提供网络交互服务时，须按第 13 条向所有远程交互用户显著提供免费获取该修改版对应源码的方式。仅指向未包含你修改的上游仓库并不够。分发 UE 打包程序还须另外满足 Epic 和第三方条款。

**需要闭源交付或其他条款？** 可联系[项目维护者](https://github.com/Nyarlathotep233)另行协商商业授权。商业授权仅覆盖权利人有权许可的部分，不替代第三方许可。使用开源许可并满足其条件，无需另购授权。
