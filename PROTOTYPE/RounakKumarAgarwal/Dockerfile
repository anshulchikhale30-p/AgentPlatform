# One image for every workload: the EVE server, the Discord gateway and the setup Job.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npx eve build && npm run web:build

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000
CMD ["npx", "eve", "start", "--host", "0.0.0.0", "--port", "3000"]
