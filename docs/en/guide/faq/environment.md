# Environment and folder errors

## DLL initialization failed

Record the first module that failed to load. On Windows x64, extract the matching ZIP into a fresh folder and launch it there. If the error identifies a missing Visual C++ runtime, use the [Microsoft x64 runtime](https://aka.ms/vs/17/release/vc_redist.x64.exe).

## Python version or path errors

The Windows launcher finds or downloads Python 3.12. Check the version printed in its window. If Windows reports `os error 448` and then **Continuing with the installed Python**, allow setup to continue with the concrete interpreter path. If it fails, check the first error and available space.

## Permission denied

Extract the entire ZIP into a permanent folder writable by your account. Check free space on both the installation drive and the user cache drive. On macOS or Linux, install Rust, Cargo and native build tools, then run `sh ./Start-Server.command` from the extracted `server` folder.

[Installation](../installation.md) · [Virtual environments](./virtual-env.md) · [Report a problem](./asking-questions.md)
