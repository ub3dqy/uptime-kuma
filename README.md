# Uptime Kuma · ub3dqy

[Читать на русском](README.ru.md)

**Website and service monitoring on your own server.** Track outages across related sites, see which step failed and follow recovery from Telegram.

![Monitoring dashboard with sample websites and observation charts](docs/media/pilot-overview-en.png)

[Quick start](#quick-start) · [Try the preview](https://github.com/ub3dqy/uptime-kuma/releases/tag/v2.5.8-ub3dqy.preview.4) · [Sample client report](https://github.com/ub3dqy/uptime-kuma/releases/download/v2.5.8-ub3dqy.preview.2/client-report-en.pdf)

## What's new in preview 4

When several sites go down together, open **Projects → Shared incidents**. One card shows the common check, affected sites and their recovery times. Link each site to its shared server check in the project settings. When delivery settings match, Kuma updates a single Telegram message. Each site keeps its own history.

The **incident assistant** has two modes. Start with manual mode.

- **Manual.** Choose **Fix with AI** on an incident to start an investigation and allow a repair on a configured site. For an explanation alone, request a diagnosis.
- **Fully automatic.** The owner enables this in **Personal AI**, confirms what data may be shared and enters the current password. Set a daily request limit and review which sites and files the assistant can access.

Diagnosis requires your own connected AI account or key. Repairs require a separately configured recovery service on the target server. For code repairs, Kuma checks the change on a copy, saves a rollback point and waits for fresh monitoring results.

### Security and compatibility

Browser notification keys require sign-in. This release improves email address validation, MQTT and JSON processing, frontend archive installation and SNMPv3 configuration. The Docker preview keeps JSONata expressions disabled by default.

**Before upgrading**, back up the database and the entire data directory, including encryption keys. Restore the backup in isolation with outbound notifications disabled. The update adds storage for shared incidents and the assistant. For rollback, restore the previous application together with its matching data.

## What you can do

| Task | What Kuma offers |
| --- | --- |
| Set up your first monitor | The guided setup walks you through adding a site, testing alerts, connecting your AI account and protecting the owner account. The first launch uses a one-time code. |
| Monitor sites and services | Check HTTP(S), response text, ping, ports, DNS, WebSockets, containers and databases. Jobs can report through push checks. The dashboard shows response times, outages, certificate expiry and gaps in observations. |
| Follow a user's journey | Open a page, click an element by its visible text and check for the expected text. A failure records the step and a screenshot. |
| Check from a second network | An independent observer on another server checks the same site. The dashboard shows each location’s result. |
| Get critical alerts to a person | Send alerts through Telegram, email and other channels. Critical alerts can fall back to a tested email channel if Telegram rejects them or nobody acknowledges them within five minutes. Delivery history tracks both provider acceptance and acknowledgement. |
| Manage checks from Telegram | See current state and recent history, pause or resume checks, manage maintenance, acknowledge an alert or request a diagnosis with `/ai`. Actions follow the user's project role. |
| Investigate an incident | Connect an OpenAI API key, sign in to a supported ChatGPT account or use an Anthropic API key for Claude. Personal AI explains the observations you allow it to see. The owner can enable automatic assistance with a daily request limit. |
| Share responsibility | Give observers, operators and administrators their own access in each project. For configured recovery targets, the owner can review a plan, approve a recovery action and verify the result. |
| Report to a client | Group sites by client, choose a period and save a PDF. Reports show outages, maintenance and observation coverage. Download retained check history as CSV. |
| Publish service status | A status page shows selected services, incident notices and scheduled maintenance. |

## A look around

### Guided setup

Add a website, set up an alert channel, select an AI provider and open the account security settings. You can return to **Settings → Getting started** any time.

![Getting started in Uptime Kuma with an example website address](docs/media/getting-started-en.png)

### Personal AI

The provider supplies the model catalog for your account. Select a model and send a short test before using it for diagnosis. Decide separately which site names, addresses and history it may use.

![Personal AI setup with Claude selected and an empty key field](docs/media/connect-ai-en.png)

### Observation history

Expand a dashboard row to inspect response times, failures and gaps by mouse, touch or keyboard.

![Expanded observation chart for a sample website](docs/media/observations-en.png)

### Browser journeys and reports

![Two steps in the browser monitor editor](docs/media/journey-en.png)

![Printable client report with uptime, downtime and observation coverage](docs/media/report-en.png)

## Quick start

1. Install and start Docker with Linux containers and Docker Compose.
2. Download **Source code (zip)** from the [current preview](https://github.com/ub3dqy/uptime-kuma/releases/tag/v2.5.8-ub3dqy.preview.4) and extract it.
3. On Windows open **Start-Kuma.cmd**. On Linux or macOS run `bash start-kuma.sh` and open the local link it prints.
4. Create your owner account with a password of at least 15 characters and follow **Getting started**.

The setup uses SQLite and stores data in a dedicated Docker volume. AI is optional. Test upgrades on a copy of your data and keep a backup of the existing installation.

[Install from a checked Docker archive](FORK.md#installation) · [First-run guide](docs/FIRST-STEPS.ru.md) · [AI and project roles](docs/PROJECTS-AND-AI.ru.md) · [Telegram](docs/TELEGRAM-CONTROL.ru.md) · [Independent observer](deploy/witness/README.ru.md)

## Feedback

[Join the seven-day trial](https://github.com/ub3dqy/uptime-kuma/issues/1) · [Report a bug](https://github.com/ub3dqy/uptime-kuma/issues/new?template=bug_report.yml) · [Suggest an improvement](https://github.com/ub3dqy/uptime-kuma/issues/new?template=feature_request.yml) · [Report a vulnerability privately](https://github.com/ub3dqy/uptime-kuma/security/advisories/new)

An independent edition based on [Uptime Kuma](https://github.com/louislam/uptime-kuma) 2.5.8 by Louis Lam and contributors. [MIT license](LICENSE).

Dima Mak / [ub3dqy](https://github.com/ub3dqy)
