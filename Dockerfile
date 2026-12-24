FROM python:3.12-slim
WORKDIR /app
COPY requirements-service.txt ./
RUN pip install --no-cache-dir -r requirements-service.txt
COPY arbiter ./arbiter
RUN useradd --system --uid 10001 arbiter && mkdir -p /app/var && chown arbiter /app/var
USER arbiter
ENV ARBITER_SERVICE=1 ARBITER_DB=/app/var/arbiter.db PYTHONUNBUFFERED=1
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/readyz', timeout=2)"]
CMD ["uvicorn", "arbiter.api:app", "--host", "0.0.0.0", "--port", "8000", "--no-server-header"]
