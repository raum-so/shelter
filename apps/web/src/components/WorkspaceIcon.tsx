import { useId } from 'react';
import { cn } from '@/lib/utils';
import type { SettingsSection } from './settings/sections';

export type WorkspaceSymbol = SettingsSection | 'home' | 'projects' | 'services' | 'server' | 'setup' | 'settings' | 'database' | 'model' | 'launch' | 'files';

// Local illustrations identify destinations. Action icons keep their familiar line treatment.
export function WorkspaceIcon({ name, className }: { name: WorkspaceSymbol; className?: string }) {
  const id = useId();
  const paint = (key: string) => `url(#${id}-${key})`;
  const silver = paint('silver');
  const green = paint('green');
  const copper = paint('copper');
  const blue = paint('blue');
  const violet = paint('violet');
  const glass = paint('glass');
  const base = (key: string, top: string, mid: string, bottom: string) => (
    <linearGradient id={`${id}-${key}`} x1="0" y1="0" x2=".28" y2="1">
      <stop stopColor={top}/><stop offset=".46" stopColor={mid}/><stop offset="1" stopColor={bottom}/>
    </linearGradient>
  );
  function artwork() {
    switch (name) {
      case 'home':
        return <>
          <path d="M22 11V5h4v11" fill={copper} stroke="#945235"/>
          <path d="M5 14 16 4l11 10v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z" fill={paint('cream')} stroke="#ae774c"/>
          <path d="M4 17 16 6l12 11" stroke="#783e27" strokeOpacity=".3" strokeWidth="4"/>
          <path d="M2 14 14.5 3a2.3 2.3 0 0 1 3 0L30 14a1.8 1.8 0 0 1-2.4 2.7L16 6.7 4.4 16.8A1.85 1.85 0 0 1 2 14Z" fill={copper} stroke="#9e5535"/>
          <path d="m3.3 14.4 12-10.5q.7-.5 1.6.1l11.5 10" stroke="#ffdfb8" strokeOpacity=".8"/>
          <path d="M12.5 28V18a3.5 3.5 0 0 1 7 0v10Z" fill="#744b37" stroke="#ffe0a6"/>
          <path d="M17.5 22h.1" stroke="#ffcf7e" strokeWidth="2"/>
        </>;
      case 'projects':
        return <>
          <path d="M2 8q0-3.5 3-3.5h7q1.5 0 3 2L17 8h10q2.5 0 2.5 3v13q0 3-3 3h-21q-3 0-3-3Z" fill={green} stroke="#447c67"/>
          <path d="m6 11 19-4 2 12-19 3Z" fill="#f3ead2" stroke="#bdb39c"/>
          <path d="m6 8 19 3v9H5Z" fill="#fffdf6" stroke="#cbcbbd"/>
          <path d="M1.8 15a2.2 2.2 0 0 1 2.4-2.5h23.6q2.6.1 2.4 2.6l-1.6 10q-.2 2.5-3 2.5H6q-2.5 0-2.8-2.5Z" fill={green} stroke="#4a8069"/>
          <path d="M3 15q0-1.4 2-1.4h22q2 0 2 1.5" stroke="#f4fff8" strokeOpacity=".75"/>
        </>;
      case 'services':
        return <>
          <path d="m2 20 14-7 14 7v3l-14 7L2 23Z" fill={violet} stroke="#76609e"/>
          <path d="m2 20 14-7 14 7-14 7Z" fill="#ded6f7" stroke="#917db6"/>
          <path d="m2 15 14-7 14 7v3l-14 7-14-7Z" fill={blue} stroke="#4c79a5"/>
          <path d="m2 15 14-7 14 7-14 7Z" fill="#c6e0f6" stroke="#779ac0"/>
          <path d="m2 9 14-7 14 7v3l-14 7-14-7Z" fill={green} stroke="#417b6b"/>
          <path d="m2 9 14-7 14 7-14 7Z" fill={glass} stroke="#639686"/>
          <path d="m4 9 12 6 12-6" stroke="#effffb" strokeOpacity=".8"/>
        </>;
      case 'server':
        return <>
          <path d="m2 11 4-6q1-1 3-1h14q2 0 3 1l4 6v14H2Z" fill={silver} stroke="#63737d"/>
          {[10,19].map(y=><g key={y}>
            <rect x="2" y={y} width="28" height="9.5" rx="2.8" fill={silver} stroke="#66747c"/>
            <rect x="4" y={y+1.6} width="24" height="6" rx="1.8" fill="#35464d"/>
            <path d={`M7 ${y+4.5}h7`} stroke="#a1b5b7" strokeWidth="1.5"/>
            <circle cx="24" cy={y+4.6} r="1.5" fill="#aeef9a"/>
          </g>)}
        </>;
      case 'setup':
        return <>
          <g transform="rotate(10 16 16)">
            <rect x="5" y="4" width="22" height="25" rx="4" fill="#bc8a55" stroke="#96663e"/>
            <rect x="7" y="6" width="18" height="21" rx="1.5" fill="#fffdf4" stroke="#e1ceb7"/>
            <rect x="11" y="2.5" width="10" height="6" rx="2.4" fill={silver} stroke="#62737a"/>
            <path d="m10 14 1.8 2 3.3-4m-5.1 9 1.8 2 3.3-4" stroke="#38795f" strokeWidth="1.8"/>
            <path d="M18 14h4m-4 7h4" stroke="#929b96" strokeWidth="1.5"/>
          </g>
        </>;
      case 'smtp':
        return (
          <g transform="rotate(-8 16 16)">
            <rect x="2.5" y="6" width="27" height="21" rx="3.5" fill={blue} stroke="#4c7cad" />
            <path d="M4 25.5 15 15q1-1 2 0l11 10.5" fill={glass} stroke="#6688a1" />
            <path d="m3.3 8 11 11q1.7 1.6 3.4 0l11-11" stroke="#264253" strokeWidth="2" opacity=".23" />
            <path d="M3 8q.4-2 2.8-2h20.4q2.3 0 2.8 2L17.6 18q-1.6 1.4-3.2 0Z" fill="#f3fafb" stroke="#5d82a6" />
            <path d="m5 7 11 9.5L27 7" stroke="#c7dcf0" />
            <circle cx="16" cy="18.2" r="3" fill={copper} stroke="#ac5a34" />
          </g>
        );
      case 'security':
        return <>
          <path d="M9 15V10a7 7 0 1 1 14 0v5" stroke="#63737d" strokeWidth="5.4" />
          <path d="M9 15V10a7 7 0 1 1 14 0v5" stroke={silver} strokeWidth="3.8" />
          <path d="M8.4 12V9.6a7.6 7.6 0 0 1 9-7.1" stroke="#fff" />
          <rect x="4" y="12.5" width="24" height="17" rx="4" fill={paint('cream')} stroke="#a5743c" />
          <path d="M5 17q0-3.2 3.2-3.2h15.6q2.7 0 3.1 2.6" stroke="#fff3c9" strokeWidth="1.25" />
          <path d="M14.4 21a2.8 2.8 0 1 1 3.2 0l.6 3.7q.2 1-1 1h-2.4q-1.2 0-1-1Z" fill="#624632" stroke="#ffedc8"/>
        </>;
      case 'cloudflare':
        return <>
          <circle cx="21.5" cy="12" r="9" fill={copper} stroke="#c26b37"/>
          <path d="M15 9q3-6 10-4" stroke="#ffe0a6" strokeWidth="1.6"/>
          <path d="M8 26a6.1 6.1 0 1 1-.7-12.1 8.7 8.7 0 0 1 16.8 2A5.2 5.2 0 1 1 25 26Z" fill={blue} stroke="#527c9c"/>
          <path d="M3 20c0-3 3-5.3 5.2-5 2-9 13-7.7 14.6.1" stroke="#f4fbff" strokeWidth="1.6"/>
          <path d="M18 20q4-6.5 9-2" stroke="#d3eafd" strokeWidth="1.3"/>
          <path d="M7 25h18" stroke="#5486af" opacity=".65"/>
        </>;
      case 'api':
        return (
          <g transform="rotate(42 16 16)">
            <path d="M13 11h6v15h4v4h-4v3h3v3h-9Z" stroke="#996132" fill={paint('cream')} />
            <path d="M15 13v21" stroke="#fff3bc" strokeWidth="1.5"/>
            <path d="M18 20v14" stroke="#bc8035" />
            <path d="M16-3a10 10 0 1 1-.01 0M16 1.3a5.7 5.7 0 1 0 .01 0" fillRule="evenodd" fill={paint('cream')} stroke="#9e662e" />
            <path d="M8 10A8.6 8.6 0 0 1 22 1" stroke="#fff4c4" strokeWidth="1.5"/>
            <path d="M10 15q6 4 12 0" stroke="#b37c3a" strokeOpacity=".7"/>
          </g>
        );
      case 'github':
        return <>
          <path d="M9 8v17m0-5c0-8 14-1 14-10V8" stroke="#486c66" strokeWidth="4.3"/>
          <path d="M9 8v17m0-5c0-8 14-1 14-10V8" stroke={green} strokeWidth="2.7"/>
          {[[9,7],[9,25],[23,7]].map(([x,y])=> <g key={x+'-'+y} transform={`translate(${x} ${y})`}>
            <circle r="5" stroke={x === 9 ? '#447d6b' : '#79669e'} fill={x === 9 ? green : violet}/>
            <circle r="2" fill="#fcfff8" stroke={x === 9 ? '#679f86' : '#a990c9'}/>
            <path d="M-3.5-.3q1-4.4 5.5-2.7" stroke="#fff" strokeWidth="1.15"/>
          </g>)}
        </>;
      case 'branding':
        return (
          <g transform="translate(9 24)">
            {[[71,green],[34,violet],[-10,copper]].map(([angle,ink]) =>
              <g transform={`rotate(${angle})`} key={angle}>
                <rect x="-5" y="-20" width="10" height="24" rx="2" fill="#fffdf3" stroke="#958d7b"/>
                <rect x="-4" y="-19" width="8" height="6" rx=".8" fill={String(ink)}/>
                <rect x="-4" y="-12" width="8" height="5" rx=".8" fill={String(ink)} opacity=".72"/>
                <rect x="-4" y="-6" width="8" height="4" rx=".8" fill={String(ink)} opacity=".38"/>
              </g>)}
            <circle r="1.6" cy=".8" fill={silver} stroke="#76756d" />
          </g>
        );
      case 'builds':
        return (
          <g transform="rotate(38 16 16)">
            <rect x="13" y="5" width="6" height="28" rx="2.4" fill={copper} stroke="#884a2b" />
            <path d="M14.5 14v16" stroke="#ffcea0" strokeWidth="1.2" />
            <path d="M4 3h5l1 2h2V3h8q6 0 11 8-7-3-11-2v3h-8v-2h-2l-1 2H4Z" fill={silver} stroke="#5f7077" />
            <path d="M13 4h6q5 0 8 3" stroke="#fff" strokeWidth="1.3" />
            <path d="M8 4v7" stroke="#77848c"/>
          </g>
        );
      case 'updates':
        return <>
          <path d="m3 17 4-5h18l4 5v9a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z" fill={silver} stroke="#52696e" />
          <path d="M4 18h6l1 3h10l1-3h6v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3Z" fill={green} stroke="#4c7f6a"/>
          <path d="M5 19h4l1 3h12l1-3h4" stroke="#d5efdc" />
          <path d="M13 2h6v8h5l-8 9-8-9h5Z" fill={blue} stroke="#477495"/>
          <path d="M14 4v7h-3l4 5" stroke="#eaf7ff" strokeWidth="1.1"/>
        </>;
      case 'settings':
        return <>
          <path d="M13 2h6l.9 3.3 2 .8 3.1-1.6 4 4.4-1.8 2.9.9 2.3 2.9.9v5l-3.5 1-1 1.8 1.6 3.2-4.3 3.3-3-1.9-2 .6-.9 2.5h-5l-.8-3.1-2.2-.9-3 1.4L3 24l1.5-3-1-2L1 18v-5l3.2-1 .9-2L3.8 7l4.3-3.7 2.6 1.9 1.6-.4Z" fill={silver} stroke="#6b7880" transform="translate(.1 .6) scale(.99 .96)"/>
          <circle cx="16" cy="16" r="9" stroke="#8c9a9e" fill={silver}/>
          <circle cx="16" cy="16" r="5.6" fill="#637379" stroke="#f8fcfb" strokeWidth="1.4"/>
          <circle cx="16" cy="16" r="3.3" fill="#dbe6e7"/>
        </>;
      case 'database':
        return <>
          {[16,10,4].map(y=><g key={y}>
            <path d={`M4 ${y+3}v6c0 5 24 5 24 0v-6Z`} fill={green} stroke="#447b68"/>
            <ellipse cx="16" cy={y+3} rx="12" ry="4" fill={glass} stroke="#518676"/>
            <path d={`M5 ${y+4}c3 4 19 4 22 0`} stroke="#eafff6"/>
          </g>)}
          <path d="M9 10v3m0 3v3m0 3v3" stroke="#f2ffff" strokeOpacity=".75" strokeWidth="2"/>
        </>;
      case 'model':
        return <>
          <path d="M9 2v28m7-28v28m7-28v28M2 9h28M2 16h28M2 23h28" stroke="#8d8ba1" strokeWidth="2.5"/>
          <rect x="5" y="5" width="22" height="22" rx="5.4" fill={violet} stroke="#6d5997"/>
          <rect x="7" y="7" width="18" height="18" rx="4.3" fill={violet} stroke="#e6dafd"/>
          <path d="M16 8.5Q17 15 23.5 16 17 17 16 23.5 15 17 8.5 16 15 15 16 8.5" fill="#fffdf6"/>
        </>;
      case 'launch':
        return <>
          <path d="M7 20q-4 2-5 10 8-1 10-5" fill={copper} stroke="#b1742c"/>
          <path d="M11 12q-7-2-9 5l8 1m10 3q2 7-5 9l-1-8" fill={copper} stroke="#ae5137"/>
          <path d="M7 19Q13 4 29 3q-1 16-16 22Z" fill={silver} stroke="#677784"/>
          <path d="M20 5q5-2 9-2 0 4-2 9Z" fill={copper} stroke="#ae5137"/>
          <circle cx="18" cy="14" r="3.4" fill={blue} stroke="#436e89"/>
        </>;
      case 'files':
        return <>
          <path d="M5 5h17l5 4v20H5Z" fill={blue} stroke="#5279a3" transform="rotate(-10 16 16)"/>
          <path d="M7 3h12l7 7v18H7Z" fill="#fffdf6" stroke="#919f9d" transform="rotate(5 16 16)"/>
          <path d="m20 3.4-1 7 7.2.3Z" fill={silver} stroke="#919f9d"/>
          <path d="m11 14 10 1m-11 3 11 1m-11 3 6 .5" stroke="#84969f" strokeWidth="1.6"/>
        </>;
    }
  }
  return <svg viewBox="0 0 32 32" width="32" height="32" fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth=".85"
    aria-hidden="true" focusable="false" className={cn('workspace-symbol size-5 shrink-0',className)}>
    <defs>
      {base('silver','#f6fbfb','#c6d0d5','#8797a0')}
      {base('green','#b4dfca','#88bca5','#568f79')}
      {base('glass','#e6fff6','#b0d7c6','#80b89c')}
      {base('copper','#ffc588','#e48e56','#b5552b')}
      {base('blue','#c4e3fd','#90bbe7','#618eb9')}
      {base('violet','#e7dffa','#baa7e5','#8267b7')}
      {base('cream','#ffe5b6','#fbd696','#e0a668')}
    </defs>
    {artwork()}
  </svg>;
}
