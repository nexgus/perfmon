# <img src="docs/images/icon.png" width="40" height="40" align="absmiddle" alt="Remote System Monitor icon, animated as while a host is being monitored"> Remote System Monitor

Remote System Monitor is a desktop GUI application for Windows and macOS that monitors the CPUs, memory, and GPUs of remote Linux hosts over SSH. It shows utilization, memory, temperature, power draw, and per-process usage. It is inspired by [htop](https://github.com/htop-dev/htop) and [nvtop](https://github.com/Syllo/nvtop).

<p align="center"><img src="docs/images/screens.gif" width="50%" alt="Remote System Monitor screens: monitor, process filter, recordings with descriptions, history with a selected maximum, the trim confirmation with its preview and the warning shown before replacing the original, a zoomed GPU chart, a marked gap with its reason, and the dark appearance with the Settings panel"></p>

## Features

- **No root, no installation, no daemon.** A regular user account with SSH access is enough. The application uploads a single executable to the remote host, and nothing keeps running after the connection closes.
- **Built-in SSH client.** OpenSSH is not required on the local machine. The application verifies host keys, never stores passwords, and reconnects automatically after an unexpected disconnection.
- **System, CPU, memory, and GPU.** The application shows system load, every logical CPU, memory, and NVIDIA, AMD, and Intel GPUs.
- **Process table.** Each row shows the CPU and GPU usage of a process. You can sort, filter, and pin rows.
- **Fine-grained sampling.** Every host is sampled every 200 ms. The charts zoom from 1 minute to 24 hours.
- **Multiple hosts.** One window monitors several hosts, each in its own tab.
- **Recording and history.** Every connection is recorded automatically. You can go back to any moment, find the maximum of each value, trim a recording, and export the charts as an image.
- **Customizable display.** You can choose the curves and arrange the cards. The interface is available in English and Traditional Chinese.

## Requirements

Local machine:

- Windows (amd64), or a Mac with Apple silicon running macOS 13 Ventura or later.

Remote host:

- Linux x86_64 with glibc. Distributions that use musl, such as Alpine Linux, are not supported.
- SSH login with a regular user account.
- A home directory that is writable and executable. The remote program is placed in `~/.rsysmon/`.

## Tested GPUs

- NVIDIA RTX PRO 6000 Blackwell Workstation Edition
- NVIDIA GeForce RTX 4080 SUPER
- Intel UHD Graphics 770 (Raptor Lake-S GT1)

## License

Remote System Monitor is released under the MIT License. See [LICENSE.md](LICENSE.md).
