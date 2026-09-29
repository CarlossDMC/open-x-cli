# open-x: daemon (Playwright Chromium) and autopost scheduler in one image.
FROM mcr.microsoft.com/playwright:v1.63.0-noble

ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    PNPM_HOME=/usr/local/share/pnpm \
    TZ=America/Sao_Paulo \
    NODE_ENV=production
ENV PATH=$PNPM_HOME:$PATH

RUN corepack enable \
 && npm install -g @anthropic-ai/claude-code@2.1.284 \
 && npm cache clean --force

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY packages/browser/package.json packages/browser/
COPY packages/daemon/package.json packages/daemon/
COPY packages/cli/package.json packages/cli/
COPY packages/mcp/package.json packages/mcp/
COPY packages/agent/package.json packages/agent/
RUN pnpm install --frozen-lockfile --prod=false

COPY tsconfig.base.json ./
COPY packages ./packages
COPY scripts ./scripts
COPY docker ./docker
RUN pnpm -r build \
 && ln -s /app/docker/x /usr/local/bin/x \
 && chmod +x /app/docker/x /app/docker/entrypoint.sh \
 && mkdir -p /home/pwuser/.config/open-x /home/pwuser/.claude-config \
 && chown -R pwuser:pwuser /home/pwuser

USER pwuser
ENV HOME=/home/pwuser \
    CLAUDE_CONFIG_DIR=/home/pwuser/.claude-config
ENTRYPOINT ["/app/docker/entrypoint.sh"]
CMD ["node", "/app/packages/daemon/dist/bin.js"]
