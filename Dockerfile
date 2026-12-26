FROM node:22-alpine AS base
WORKDIR /app

COPY package.json package-lock.json* ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm install

COPY apps/api apps/api
COPY apps/web apps/web

RUN npm run build

ENV NODE_ENV=production
ENV PORT=4000
ENV SERVE_STATIC=true

EXPOSE 4000
CMD ["npm", "--workspace=apps/api", "run", "start"]
