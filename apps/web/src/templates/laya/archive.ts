import { strToU8, zipSync } from 'fflate';
import dockerfile from '../../../../server/assets/inference/laya/Dockerfile?raw';
import requirements from '../../../../server/assets/inference/laya/requirements.txt?raw';
import fetchModel from '../../../../server/assets/inference/laya/fetch_model.py?raw';
import service from '../../../../server/assets/inference/laya/service.py?raw';

export function layaArchive() {
  const bytes = zipSync({
    Dockerfile: strToU8(dockerfile),
    'requirements.txt': strToU8(requirements),
    'fetch_model.py': strToU8(fetchModel),
    'service.py': strToU8(service),
  });
  return new File([new Uint8Array(bytes)], 'laya.zip', { type: 'application/zip' });
}
