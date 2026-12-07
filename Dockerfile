FROM python:3.12-slim
WORKDIR /app
COPY requirements-service.txt ./
RUN pip install --no-cache-dir -r requirements-service.txt
COPY arbiter ./arbiter
ENV ARBITER_SERVICE=1 ARBITER_DB=/app/var/arbiter.db
RUN mkdir -p /app/var
EXPOSE 8000
CMD ["uvicorn", "arbiter.api:app", "--host", "0.0.0.0", "--port", "8000"]
