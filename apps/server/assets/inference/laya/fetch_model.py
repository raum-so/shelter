"""Build-time download of the five multilingual checkpoint files only."""
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen

REVISION = "e9012d95a9af8ff33cddf5745ab6003a4b5b2557"
FILES = {
    "encoder/config.json": (1938, "83f6916d13ef0f556ac461f28308dc2bffa7ebeadee8ec9e2db5812020ea5bb4"),
    "rl_agent_config.json": (472, "25061739243b617ad88d1219ba6f8a9c86c5881ca28df024fa2d9b3b2fcc30c6"),
    "tokenizer/tokenizer_config.json": (524, "6c6b2d8e3c84ce0e671c129cd6b374b235d6f9863042a5836358d00a89bbb5a1"),
    "tokenizer/tokenizer.json": (34363188, "609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f"),
    "model.safetensors": (643835514, "9d628fd971b700382ac6f65920a86f149777b2e748e0c955fb3b19695aa8f204"),
}


def fetch():
    for name, (size, digest) in FILES.items():
        dest = Path("model") / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        url = f"https://huggingface.co/Infin8-AI/laya/resolve/{REVISION}/multilingual/{name}"
        checksum = sha256()
        with urlopen(url, timeout=90) as response, dest.open("xb") as file:
            while chunk := response.read(1024 * 1024):
                if file.tell() + len(chunk) > size:
                    raise ValueError(f"Oversized model file: {name}")
                checksum.update(chunk)
                file.write(chunk)
        if dest.stat().st_size != size or checksum.hexdigest() != digest:
            raise ValueError(f"Model verification failed: {name}")


if __name__ == "__main__":
    fetch()
