# Third-party notices

See [LICENSE](LICENSE) for the license of each original project component.
Keep upstream copyright and license notices when copying or redistributing the corresponding components.

- Portions of `Platform/Common`, `Platform/Signalling`, `Platform/Frontend/library`, `Platform/ControlPlane` and `Platform/SignallingWebServer` are drawn from or adapted from [Epic Games Pixel Streaming Infrastructure](https://github.com/EpicGamesExt/PixelStreamingInfrastructure), under the [Epic Games MIT license](Platform/LICENSE.md). The source snapshot uses the `ue5.7` package identifiers.
- `Source/Dashboard/src/fsr.js` adapts AMD FidelityFX Super Resolution 1.0 (EASU and RCAS) for WebGL2. Copyright (c) 2021 Advanced Micro Devices, Inc. The [MIT notice](Source/Dashboard/src/fsr.js) is retained in the source and browser bundle. [Reference implementation](https://github.com/GPUOpen-Effects/FidelityFX-FSR/blob/master/ffx-fsr/ffx_fsr1.h).
- Unreal Engine and its Pixel Streaming 2 plugin are separate prerequisites, governed by [Epic's Unreal Engine license](https://www.unrealengine.com/eula/unreal). The sample references engine primitives by path. This repository does not distribute the engine, its binaries or its assets. Check the applicable terms, third-party notices and any required credits before distributing a packaged application.
- The Windows build uses Node.js, Electron, Chromium, React, Lucide, qrcode.react and Pion TURN, among others. See `Platform/package-lock.json`, `Platform/Product/Relay/go.mod` and `go.sum`. Build scripts collect notices under `Services/Licenses` and `Services/Desktop`. Review the resulting package before redistribution.
- The browser bundle includes Epic's MIT code, `sdp` and `ws` (MIT) and `@protobuf-ts/runtime` (Apache-2.0 plus [BSD-3-Clause notices](LICENSES/protobuf-ts-BSD.txt) for the varint and UTF-8 implementations). Keep the bundled notices intact.
- The optional gateway builds from pinned Node.js, Caddy, coturn and ws dependencies. See `Source/LinuxGateway/build.py`, `runtime.sha256` and `Tunnel/package-lock.json`. Keep their licenses and notices, including those in the Debian package, when distributing gateway binaries.

Unreal Engine is a trademark of Epic Games, Inc. This is an independent project.
