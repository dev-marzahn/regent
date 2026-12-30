FROM node:24.22.1-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8090 PRIVATE_KEY_FILE=/keys/private-key
COPY package.json ./
RUN npm install --ignore-scripts && mkdir /keys && chown node:node /keys
COPY *.js ./
USER node
VOLUME /keys
EXPOSE 8090
CMD ["node", "server.js"]
