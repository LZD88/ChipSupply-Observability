FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.conf /etc/nginx/security-headers.conf
COPY index.html /usr/share/nginx/html/index.html
COPY styles.css /usr/share/nginx/html/styles.css
COPY app.js /usr/share/nginx/html/app.js
COPY quality.mjs /usr/share/nginx/html/quality.mjs
COPY workbench.mjs /usr/share/nginx/html/workbench.mjs
COPY trends.mjs /usr/share/nginx/html/trends.mjs
COPY releases.mjs /usr/share/nginx/html/releases.mjs
COPY diagnostics.mjs /usr/share/nginx/html/diagnostics.mjs
COPY investigation.mjs /usr/share/nginx/html/investigation.mjs
COPY conclusions.mjs /usr/share/nginx/html/conclusions.mjs
COPY read-fetch.mjs /usr/share/nginx/html/read-fetch.mjs
COPY refresh.mjs /usr/share/nginx/html/refresh.mjs
COPY prometheus.mjs /usr/share/nginx/html/prometheus.mjs
COPY preparation.mjs /usr/share/nginx/html/preparation.mjs
COPY alerts.mjs /usr/share/nginx/html/alerts.mjs
COPY quality-loop.mjs /usr/share/nginx/html/quality-loop.mjs
EXPOSE 80
COPY links.mjs /usr/share/nginx/html/links.mjs
COPY navigation.mjs /usr/share/nginx/html/navigation.mjs
