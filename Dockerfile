FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json ./
RUN npm install
COPY tsconfig.json tsconfig.build.json ./
COPY src/ ./src/
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8788
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/dist/ ./dist/
USER node
EXPOSE 8788
CMD ["node", "dist/start.js"]
