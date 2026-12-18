# Command Center

One page for a home lab: is everything up, what should I fix, what is in the news, which jobs are new. It runs on a small server with 4 GB of memory and needs nothing but Python.

![The Command Center with sample data](screenshot.jpg)

The house is the lab: one room for each machine, one window for each app. Lit: the app answers. Dark with a red line: it is down. Select a window to open the app.

| Page | What it answers |
|---|---|
| Overview | What runs, what is new, what needs me |
| Radar | News about attacks, AI and tools on one scope. The middle is now, the edge is three days ago |
| Mail | Which mails need me, and which jobs are new |
| Markets | The prices I follow |
| Apps | Every app and how fast it answers. Heavy ones start and stop here |
| Security | Holes that attackers use now, alerts in plain words, one hunt a day |
| System | Processor, memory, disks, the DNS filter, backups |

## Try it

```bash
python server.py --demo
```

Open `http://127.0.0.1:8700`. Everything you see is sample data. `?wall=1` shows the version for an old phone on the wall; there a blind that hangs low means a slow answer.

## How it works

```text
collectors (every few minutes) -> small JSON files -> server.py -> one page
                                                          ^
laptop <- asks every 10 seconds: "start or stop anything?" |
```

- **No framework, no packages.** The server is one Python file with the standard library, the page is plain JavaScript and CSS.
- **Old data is never shown as fresh.** Each card knows how old its data may be and says so when it is late.
- **The laptop is never called.** The Start and Stop buttons leave a note; the laptop picks it up. So the laptop needs no open port.

## Security

- Headlines, job titles and mail subjects come from strangers. The page never builds HTML from them: a test fails if `innerHTML` or anything like it appears in the code.
- A strict content security policy: no outside scripts, fonts or images.
- Only `http` and `https` links are clickable.
- Changing something needs a custom header, so another website cannot press the buttons for you.
- It listens on `127.0.0.1`. Use a VPN such as Tailscale in front of it, not a port forward.

## Tests

```bash
python -m unittest discover -s tests
```

## What I would change

The collectors are not in this repo yet: they are tied to my own machines. `sample-data/` shows the shape of every file the page reads.

Icons: [Lucide](https://lucide.dev), ISC licence.
