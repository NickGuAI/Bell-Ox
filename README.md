# BellOx

BellOx is the bot layer of HappyHerd as a standalone command line tool. One Superagent, OldBlue, coordinates one project manager per project. Work is dispatched from comments in Google Docs, memory is kept in local files, and a Hub template gives every user the same starting page. HappyHerd remains the app and web interface. BellOx is meant to work without it.

## Status

Pre-release. There is nothing to install yet.

BellOx is being built from the TypeScript command line tool that already ships in [HappyHerd](https://github.com/NickGuAI/HappyHerd). That tool already manages sessions, projects and machine pairing, and starts sessions for several coding agents.

The plan and the state of each step are in [ROADMAP.md](ROADMAP.md).

## Target first run

```sh
npm install -g bellox
bellox setup
```

These commands do not work yet. Do not rely on any package named `bellox` until a release in this repository links it.

## License

MIT. See [LICENSE](LICENSE).
