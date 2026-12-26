# Installing Docker

You only need Docker to [let a model work on a project](agent.md) in isolation. Chatting works without it, and so do
projects, but then [nothing is isolated](agent.md#without-docker).

## Windows

You need Windows 10 (22H2) or 11 (23H2 or newer), 64-bit, with 8 GB of memory and virtualization turned on in the BIOS.

1. Open PowerShell as administrator, run `wsl --install`, or `wsl --update` if you already have WSL, and restart if asked.
2. Install Docker Desktop from the [official page](https://docs.docker.com/desktop/setup/install/windows-install/), or with
   `winget install Docker.DockerDesktop`. Keep the WSL 2 option.
3. Start Docker Desktop from the Start menu and accept the terms.

Docker's page names the Enterprise, Pro and Education editions. This project was also tested on Windows 11 Home.

## macOS

You need one of the three latest macOS versions and at least 4 GB of memory.

1. Install Docker Desktop from the [official page](https://docs.docker.com/desktop/setup/install/mac-install/) (choose
   Apple silicon or Intel), or with `brew install --cask docker-desktop`.
2. Start Docker from Applications and accept the terms.

## Linux

Install Docker Engine with the [official guide for your distribution](https://docs.docker.com/engine/install/). Then allow
your user to use it, and log out and in again:

```
sudo groupadd docker
sudo usermod -aG docker $USER
```

> Members of the `docker` group have the same power as root on that computer. If you don't want that, use
> [rootless Docker](https://docs.docker.com/engine/security/rootless/).

## Check that it works

```
docker run --rm hello-world
```

The third step of this app's setup shows the same. To test the isolation itself, run `npm test`: the container tests start
a real container and try to reach the internet, this computer and files outside the copy.

The first task downloads an image, for example `node:24-slim`. A container may use up to 4 GB of memory.

## Licence

Docker Desktop is free for personal use, education, non-commercial open source projects and small businesses (fewer than
250 employees and less than 10 million USD in yearly revenue). Others need a paid subscription. Docker Engine on Linux isn't
affected. See [Docker's terms](https://docs.docker.com/subscription/desktop-license/).

## Common problems

| What you see | What to do |
|---|---|
| Docker is not installed | Restart this app after installing Docker, so it finds the new program |
| Docker is not running | Start Docker Desktop and wait until it says it is running. On Linux: `sudo systemctl start docker` |
| "permission denied" on Linux | Your user isn't in the `docker` group yet, or you haven't logged in again since |
| Docker must be set to Linux containers | Right-click the Docker icon in the Windows taskbar, "Switch to Linux containers" |
| Docker Desktop closes right after starting (Windows) | Another program may be using the pipe `docker_engine`. Apps built on Podman do this, for example UniFi OS Server. Close that program, then start Docker Desktop |
| Containers left over after a crash | They are frozen and removed when you start the next task |
