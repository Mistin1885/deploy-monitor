# Build BU18-RD2 Core, CLI and Periphery from this repository.
FROM rust:1.98.0-trixie AS core-builder
WORKDIR /builder
COPY Cargo.toml Cargo.lock ./
COPY lib ./lib
COPY client/core/rs ./client/core/rs
COPY client/periphery ./client/periphery
COPY bin ./bin
COPY xtask ./xtask
RUN cargo test --locked --release -p komodo_periphery stack::releases::tests && \
    cargo build --locked --release -p komodo_core -p komodo_cli -p komodo_periphery

FROM node:24.19.0-alpine AS ui-builder
WORKDIR /builder
RUN corepack enable && corepack prepare yarn@1.22.22 --activate
COPY client/core/ts ./client
COPY ui ./ui
RUN cd client && yarn install --frozen-lockfile && yarn build && yarn link
RUN cd ui && yarn link komodo_client && yarn install --frozen-lockfile && yarn build

FROM ghcr.io/moghtech/komodo-periphery:2.3.4 AS periphery
COPY --from=core-builder /builder/target/release/periphery /usr/local/bin/periphery
ARG SOURCE_REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/Mistin1885/deploy-monitor"
LABEL org.opencontainers.image.revision=$SOURCE_REVISION

FROM ghcr.io/moghtech/komodo-core:2.3.4 AS core
COPY --from=core-builder /builder/target/release/core /usr/local/bin/core
COPY --from=core-builder /builder/target/release/km /usr/local/bin/km
COPY --from=ui-builder /builder/ui/dist /app/ui
LABEL org.opencontainers.image.title="BU18-RD2 (fork source build)"

ARG SOURCE_REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/Mistin1885/deploy-monitor"
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
