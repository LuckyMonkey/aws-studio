# AWS Studio on the fridge (dev copies via `fridge dev up aws-studio`): fridge packaging kept IN this branch so the
# dev loop can build it from the repo alone (the copy in fridge-go ops/aws-studio serves the live compose app).
# Build context: this repository with .fridge/ (fridge-host: an empty project, Studio as a visualizer).
#   docker build -f fridge.Dockerfile -t fridge-aws-studio:<commit> .
#
# 1.0 opens a PROJECT outside its own installation, and that project installs the framework (aws-studio) itself.
# The fridge uses Studio as a visualizer (the Fridge lenses come from plugins), so the project is an empty one:
# fridge-host/framework.config.ts declares no workloads.
FROM fridge-tanstack:1 AS build
USER root
# Build in the final paths: Studio resolves its installation and the project by real path.
COPY . /opt/aws-studio
WORKDIR /opt/aws-studio
RUN node .fridge/studio-install.mjs /opt/aws-studio \
 && VITE_BASE=/aws-studio/ STUDIO_BASE_PATH=/aws-studio/ npm --workspace framework-studio run build \
 && test -f client-app/dist/index.html \
 && mkdir -p /opt/fridge-project release \
 && cp .fridge/package.json .fridge/.nvmrc .fridge/framework.config.ts /opt/fridge-project/ \
 && sh .fridge/make-project.sh /opt/aws-studio /opt/fridge-project \
 && cp /opt/fridge-project/aws-studio-*.tgz release/ \
 && rm -rf .git client-app/test/browser /root/.npm

FROM fridge-node:24
COPY --from=build --chown=node:node /opt/aws-studio /opt/aws-studio
COPY --from=build --chown=node:node /opt/fridge-project /opt/fridge-project
WORKDIR /opt/aws-studio
ENV NODE_ENV=production \
    STUDIO_PROJECT=/opt/fridge-project \
    STUDIO_STATIC_DIR=/opt/aws-studio/client-app/dist \
    STUDIO_BASE_PATH=/aws-studio/ \
    FRAMEWORK_STUDIO_BIND_HOST=0.0.0.0
EXPOSE 4590
CMD ["node", "--import", "tsx", "client-app/server/index.ts", "--port", "4590"]
