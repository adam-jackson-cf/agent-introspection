# Minimal multi-stage OCI image for Agent Introspection analytics host roles
# (`facts-init`, `gateway`, `dashboard`, and CLI).
#
# Runtime stage contains only Node.js 22 Alpine + zero-dependency built bundles
# (no Bun, no build toolchain, no node_modules, runs as non-root `node`).

FROM oven/bun:1.3.0-alpine AS builder
WORKDIR /src

COPY dashboard/package.json dashboard/bun.lock dashboard/
RUN bun install --cwd dashboard --frozen-lockfile

COPY README.md SECURITY.md tsconfig.json ./
COPY packages ./packages
COPY telemetry ./telemetry
COPY dashboard ./dashboard
COPY scripts ./scripts
COPY .agents/skills ./.agents/skills

RUN bun scripts/build-release.ts --out /out

FROM node:22-alpine AS runtime
LABEL org.opencontainers.image.source="https://github.com/adam-jackson-cf/agent-introspection" \
      org.opencontainers.image.description="Self-hosted telemetry, diagnostics, and dashboard for AI coding agents"

WORKDIR /opt/agent-introspection
COPY --from=builder /out/package/package.json ./package.json
COPY --from=builder /out/package/bin ./bin
COPY --from=builder /out/package/telemetry ./telemetry
COPY --from=builder /out/package/dashboard ./dashboard
COPY --from=builder /out/package/skills ./skills

RUN ln -sf /opt/agent-introspection/bin/agent-introspection.mjs /usr/local/bin/agent-introspection

USER node
EXPOSE 4173 4320

ENTRYPOINT ["node"]
CMD ["/opt/agent-introspection/bin/agent-introspection.mjs", "--help"]
