FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 DATA_DIR=/data
RUN useradd --system --uid 10002 dash
WORKDIR /app
COPY server.py ./
COPY static ./static
COPY sample-data ./sample-data
USER dash
EXPOSE 8700
# Binds all interfaces INSIDE the container; compose publishes it only as 127.0.0.1:8700 and tailscale serve exposes it.
HEALTHCHECK --interval=30s --timeout=4s CMD python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8700/api/healthz', timeout=3)" || exit 1
CMD ["python", "server.py", "--host", "0.0.0.0", "--data", "/data"]
