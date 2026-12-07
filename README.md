# <img src="docs/images/icon.png" width="40" height="40" align="absmiddle" alt="Remote System Monitor icon, animated as while a host is being monitored"> Remote System Monitor

Remote System Monitor is a desktop GUI application for Windows and macOS that monitors the CPUs, memory, and GPUs of remote Linux hosts over SSH. It shows utilization, memory, temperature, power draw, and per-process usage in real time, in a layout similar to `nvtop`.

<p align="center"><img src="docs/images/screens.gif" width="50%" alt="Remote System Monitor screens: monitor, process filter, recordings with descriptions, history with a selected maximum, the trim confirmation with its preview and the warning shown before replacing the original, a zoomed GPU chart, a marked gap with its reason, and the dark appearance with the Settings panel"></p>

## Features

- **No root required.** A regular user account with SSH access is enough.
- **Nothing to install on the remote host.** The application uploads a single executable to the remote host. It does not depend on `nvtop`, `nvidia-smi`, or any other tool. When the remote copy differs from the one bundled with the application, the application shows a notice and replaces the copy.
- **No remote daemon.** The remote program runs only while the SSH connection is open. It installs no service and leaves no background process.
- **CPU, memory, and system load.** A System card shows CPU, I/O, and memory pressure (PSI), load average, and the number of tasks. A CPU card shows the utilization of every logical CPU, grouped into P-cores and E-cores on hybrid CPUs, and a click on a logical CPU draws its curve. The Main Memory card breaks RAM down into used, shared, buffers, and cache, plus compressed memory on hosts that use zswap, and also shows SWAP.
- **Multiple vendors.** NVIDIA (NVML), AMD and Intel (sysfs / fdinfo). On NVIDIA GPUs that support GPM, the GPU card also shows SM utilization, SM occupancy, and tensor utilization.
- **Multiple hosts.** One application window can monitor one or more hosts. Each monitored host has its own tab.
- **Fine-grained sampling.** Every host is sampled every 200 ms. The monitor charts zoom smoothly from 1 minute to 24 hours with the toolbar buttons, Ctrl or ⌘ plus the scroll wheel, or a trackpad pinch.
- **Customizable layout.** You can choose the curves of each card type with the Curves button, drag cards to reorder them, set the number of cards per row, hide devices you do not need, hide the charts to show only the readouts, and maximize a single card.
- **Process table.** The process table lists all processes of a host. You can sort it by any column, filter it by GPU, user, or command, and pin rows to the top.
- **Automatic recording.** Every connection is recorded to a file on the local machine. The recordings are listed per host. You can open or delete them, and add a description to each recording.
- **History.** The history view opens a recording. You can drag on a chart to zoom in to a time range, and click a chart to pin a time and see the processes at that time. A summary card shows the maximum of each value over the whole recording, and a click on a maximum pins the time it occurred and scrolls to the card of that device. You can trim a recording to the displayed time range, and export the displayed charts as a PNG image.
- **Gaps are marked.** A chart does not join the line across a period without data. The period is shaded, and its tooltip gives the reason, such as a disconnection.
- **Automatic reconnection.** After an unexpected disconnection, the application reconnects without a dialog and continues the same recording.
- **Runs in the background.** Monitoring and recording continue while the window is minimized. While any host is being monitored, the application icon in the macOS Dock or the Windows taskbar is animated.
- **Host key verification and passwordless login.** The application asks for confirmation when the key of a host is unknown or has changed. After a login with a password, it offers to copy the public key of this computer to the host, and generates a key first if there is none. The SSH client is built in, so OpenSSH is not required on the local machine.
- **Uses `~/.ssh/config`.** A host name from `~/.ssh/config` fills in the port and key file in the host form.
- **Light and dark appearance, English and Traditional Chinese.** Both are set in the Settings panel and take effect immediately.
- **Non-intrusive.** The application does not change any system setting on the remote host.
- **No stored passwords.** Login passwords and key passphrases are never written to disk or to the operating system's credential store.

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
