# Desktop runtime and virtual environments

## Do I need Python or uv on Windows?

On Windows x64, follow the [installation guide](../installation.md). The launcher downloads uv into `.launcher-tools` if needed. It prepares Python 3.12, reads `requirements.txt` and `config/venv.json.example`, downloads the matching YK engines and verifies their hashes. The launcher can use its own uv even if a separate terminal cannot find it.

## Setup is taking a long time

Check `nextPreparation` at the address printed by the launcher with `/health` appended. During `preparing`, the Server accepts Next jobs and waits for shared downloads. `ready` means setup succeeded. `retry-on-demand` means a translation can retry a failed setup. Check the first error, folder permissions and connectivity. Restart from the same folder to reuse complete downloads.

## The folder was moved

Virtual environments can record absolute paths. Restore the original path or extract a fresh ZIP into its final location and restart. Keep your old configuration and translations. Update shortcuts to point to the new launcher.

## I maintain my own environment

On Windows, Conda generally uses `python.exe` at the environment root and uv uses `Scripts/python.exe`. Verify the selected interpreter before following the [environment maintenance guide](../package-update.md). The legacy engine needs its own PyMuPDF version. Keep it separate from Next.
