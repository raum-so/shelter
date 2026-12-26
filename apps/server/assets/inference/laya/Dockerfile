FROM python:3.12-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 OMP_NUM_THREADS=2 TOKENIZERS_PARALLELISM=false HOME=/tmp
COPY requirements.txt .
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch==2.13.0 && pip install --no-cache-dir -r requirements.txt
COPY fetch_model.py .
RUN python fetch_model.py
COPY service.py .
RUN groupadd -g 10001 inference && useradd -u 10001 -g 10001 -M -d /tmp -s /usr/sbin/nologin inference
USER 10001:10001
EXPOSE 8000
CMD ["python", "service.py"]
