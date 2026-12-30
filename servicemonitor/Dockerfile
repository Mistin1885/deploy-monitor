# Build Deploy Monitor Core, CLI and Periphery from this repository.
FROM rust:1.98.0-trixie AS core-builder
ARG TARGETARCH
WORKDIR /builder
COPY Cargo.toml Cargo.lock ./
COPY lib ./lib
COPY client/core/rs ./client/core/rs
COPY client/periphery ./client/periphery
COPY bin ./bin
COPY xtask ./xtask
RUN --mount=type=cache,id=deploy-monitor-cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=deploy-monitor-cargo-git,target=/usr/local/cargo/git,sharing=locked \
    --mount=type=cache,id=deploy-monitor-target-rust198-${TARGETARCH},target=/builder/target,sharing=locked \
    cargo test --locked --release -p git commit::tests && \
    cargo test --locked --release -p komodo_periphery stack:: && \
    cargo test --locked --release -p komodo_core helpers::builder::tests && \
    cargo test --locked --release -p komodo_core helpers::update::tests && \
    cargo test --locked --release -p komodo_core resource::procedure::tests && \
    cargo test --locked --release -p komodo_core access::tests && \
    cargo test --locked --release -p komodo_core backup::tests && \
    cargo test --locked --release -p komodo_core auth::registration::tests && \
    cargo test --locked --release -p komodo_core api::openapi::tests && \
    cargo test --locked --release -p komodo_core api::guide::tests && \
    cargo test --locked --release -p komodo_core api::deployment_links::tests && \
    cargo test --locked --release -p komodo_core portal::tests && \
    cargo build --locked --release -p komodo_core -p komodo_cli -p komodo_periphery && \
    mkdir -p /out && cp target/release/core target/release/km target/release/periphery /out/

FROM node:24.19.0-alpine AS ui-builder
WORKDIR /builder
RUN corepack enable && corepack prepare yarn@1.22.22 --activate
COPY servicemonitor/install-yarn-dependencies.sh /usr/local/bin/install-yarn-dependencies
COPY client/core/ts/package.json client/core/ts/yarn.lock ./client/
RUN --mount=type=cache,id=deploy-monitor-yarn-npm-v1,target=/yarn-cache,sharing=locked \
    sh /usr/local/bin/install-yarn-dependencies client
COPY ui/package.json ui/yarn.lock ./ui/
RUN --mount=type=cache,id=deploy-monitor-yarn-npm-v1,target=/yarn-cache,sharing=locked \
    sh /usr/local/bin/install-yarn-dependencies ui
COPY client/core/ts ./client
RUN cd client && yarn build && yarn link
COPY ui ./ui
RUN cd ui && yarn link komodo_client && \
    node --experimental-strip-types --test tests/*.test.ts && yarn build

FROM ghcr.io/moghtech/komodo-periphery:2.3.4 AS periphery
COPY --from=core-builder /out/periphery /usr/local/bin/periphery
ARG SOURCE_REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/Mistin1885/deploy-monitor"
LABEL org.opencontainers.image.revision=$SOURCE_REVISION

FROM ghcr.io/moghtech/komodo-core:2.3.4 AS core
COPY --from=core-builder /out/core /usr/local/bin/core
COPY --from=core-builder /out/km /usr/local/bin/km
COPY --from=ui-builder /builder/ui/dist /app/ui
ENV KOMODO_GUIDE_DIR=/app/docs
COPY docs/deploy-*-zh-TW.html /app/docs/
LABEL org.opencontainers.image.title="Deploy Monitor (fork source build)"

ARG SOURCE_REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/Mistin1885/deploy-monitor"
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
