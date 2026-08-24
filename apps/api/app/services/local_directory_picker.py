from __future__ import annotations

import os
import subprocess
from dataclasses import dataclass
from pathlib import Path


class LocalDirectoryPickerError(RuntimeError):
    pass


@dataclass(frozen=True)
class LocalDirectorySelection:
    repository_path: str | None
    supported: bool


class LocalDirectoryPicker:
    def pick(self) -> LocalDirectorySelection:
        if os.name != "nt":
            return LocalDirectorySelection(
                repository_path=None,
                supported=False,
            )

        script = r"""
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms

$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = "Выберите папку репозитория"
$dialog.ShowNewFolderButton = $false

$result = $dialog.ShowDialog()

if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
    Write-Output $dialog.SelectedPath
}
"""

        try:
            completed = subprocess.run(
                [
                    "powershell.exe",
                    "-NoProfile",
                    "-STA",
                    "-Command",
                    script,
                ],
                check=False,
                capture_output=True,
                encoding="utf-8-sig",
                errors="replace",
            )
        except OSError as exc:
            raise LocalDirectoryPickerError(
                "Не удалось открыть системный выбор папки"
            ) from exc

        if completed.returncode != 0:
            message = completed.stderr.strip() or "PowerShell завершился с ошибкой"
            raise LocalDirectoryPickerError(message)

        raw_path = completed.stdout.strip()

        if not raw_path:
            return LocalDirectorySelection(
                repository_path=None,
                supported=True,
            )

        path = Path(raw_path).expanduser().resolve()

        if not path.is_dir():
            raise LocalDirectoryPickerError(
                f"Выбранный путь не является папкой: {path}"
            )

        return LocalDirectorySelection(
            repository_path=str(path),
            supported=True,
        )