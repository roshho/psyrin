<img src="assets/icon.svg" width="64" height="64" alt="">

# psyrin

Starter repository for the SmartCare diagnosis-filing take-home assignment. The [assignment brief](docs/sandbox-user-d.pdf) contains the requirements and deliverables. The sandbox login and one-time password link are available in the original handout.

## Development setup

This repository uses the dev-kit `minimal` profile. After cloning, run the following from the repository root.

```sh
git submodule update --init
./docs/github/dev-kit/bin/dev-kit doctor
make setup
make verify
```

Created in [T3 Code](https://t3.codes).
