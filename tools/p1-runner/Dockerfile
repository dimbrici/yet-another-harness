# syntax=docker/dockerfile:1
#
# P1 container runner images.
#
# One Dockerfile, two targets:
#   * agent    - harness, workspace tooling, entrypoint. No check toolchain, no tests.
#   * verifier - workspace tooling, check toolchain (python3 + pytest), graded test tree.
#
# Base image is pinned by digest. Everything the harness needs at runtime is installed
# here; nothing is installed on the host.
#
# Build both targets with tools/p1-runner/p1-runner build (records digests in images.json),
# or by hand:
#   docker build --platform linux/arm64 --target agent    -t p1-agent:local .
#   docker build --platform linux/arm64 --target verifier -t p1-verifier:local .

ARG BASE_IMAGE=node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

# --- shared base: workspace tooling only -------------------------------------------
FROM ${BASE_IMAGE} AS base

ARG BASE_IMAGE
LABEL org.p1.base-image="${BASE_IMAGE}"
LABEL org.p1.platform="linux/arm64"

ENV DEBIAN_FRONTEND=noninteractive
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
ENV NPM_CONFIG_FUND=false

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        git \
        procps \
        ripgrep \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace

# --- agent: harness + entrypoint ----------------------------------------------------
FROM base AS agent

ARG PI_VERSION=1.7.0
ARG HERDR_VERSION=0.9.5
ARG HERDR_SHA256=17d7536f2da50859523680ef279dffcac8e4a235f4e46fe8da6c2ec44141897c

RUN npm install -g --ignore-scripts "@earendil-works/pi-coding-agent@${PI_VERSION}" \
    && npm cache clean --force

# Herdr is the terminal/agent control binary the harness shells out to. Pinned release
# asset plus checksum; the build fails rather than shipping an unverified binary.
RUN curl --fail --silent --show-error --location \
        --output /usr/local/bin/herdr \
        "https://github.com/herdrdev/herdr/releases/download/v${HERDR_VERSION}/herdr-linux-aarch64" \
    && echo "${HERDR_SHA256}  /usr/local/bin/herdr" | sha256sum --check --strict - \
    && chmod 0755 /usr/local/bin/herdr

COPY image/entrypoint.mjs /opt/p1/entrypoint.mjs
RUN chmod 0755 /opt/p1/entrypoint.mjs

# Mount points: /trial is the per-trial area (the recorded configuration is mounted
# read-only), /workspace is the code under test, /p1/agent is the harness state
# directory that stays inside the container.
RUN mkdir -p /trial /workspace /p1/agent

ENTRYPOINT ["/opt/p1/entrypoint.mjs"]

# --- verifier: check toolchain + graded tests ---------------------------------------
FROM base AS verifier

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        python3 \
        python3-pytest \
    && rm -rf /var/lib/apt/lists/*

COPY image/checks /opt/p1-checks

RUN python3 --version && python3 -m pytest --version

WORKDIR /workspace

CMD ["python3", "-m", "pytest", "/opt/p1-checks/tests", "-q"]
