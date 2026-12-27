/**
 * AUREX Hub - Real Code Obfuscator Engine (Lua & HTML)
 * Supports multiple protection tiers: standard, high, maximum
 */

function randomIdent(prefix = '_ax', len = 6) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let out = prefix;
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

function xorBytes(str, key) {
  const buf = Buffer.from(str, 'utf8');
  const out = [];
  for (let i = 0; i < buf.length; i++) {
    out.push(buf[i] ^ key[i % key.length]);
  }
  return out;
}

function stripLuaComments(code) {
  let out = code.replace(/--\[\[[\s\S]*?\]\]/g, '');
  out = out.replace(/--[^\n]*/g, '');
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

function obfuscateLua(source, level = 'high') {
  const cleaned = level === 'standard' ? source.trim() : stripLuaComments(source);
  const vKey = randomIdent('_k', 5);
  const vData = randomIdent('_d', 5);
  const vOut = randomIdent('_o', 5);
  const vIdx = randomIdent('_i', 5);
  const vFn = randomIdent('_run', 5);

  const keyLen = level === 'maximum' ? 11 : level === 'high' ? 7 : 4;
  const keyBytes = Array.from({ length: keyLen }, () => Math.floor(Math.random() * 200) + 33);
  const encoded = xorBytes(cleaned, keyBytes);

  const header = `--[[ Protected by AUREX Hub Shield v2.6 | Tier: ${level.toUpperCase()} | @aurexhub2026 ]]\n`;
  if (level === 'standard') {
    const rawBytes = Array.from(Buffer.from(cleaned, 'utf8'));
    return (
      header +
      `local ${vData}={${rawBytes.join(',')}}\n` +
      `local ${vOut}=""\n` +
      `for ${vIdx}=1,#${vData} do ${vOut}=${vOut}..string.char(${vData}[${vIdx}]) end\n` +
      `local ${vFn}=(loadstring or load)(${vOut})\n` +
      `if ${vFn} then return ${vFn}() end`
    );
  }

  const chunkSize = 18;
  const chunkVars = [];
  const chunkDefs = [];
  for (let i = 0; i < encoded.length; i += chunkSize) {
    const cv = randomIdent('_c', 4);
    chunkVars.push(cv);
    chunkDefs.push(`local ${cv}={${encoded.slice(i, i + chunkSize).join(',')}}`);
  }

  const decoy =
    level === 'maximum'
      ? `local ${randomIdent('_g', 4)}=function() return "AUREX_INTEGRITY_OK" end\n`
      : '';

  return (
    header +
    `return (function(...)\n` +
    `${decoy}` +
    `local ${vKey}={${keyBytes.join(',')}}\n` +
    `local ${vData}={}\n` +
    `${chunkDefs.join('\n')}\n` +
    `local function _m(t) for i=1,#t do ${vData}[#${vData}+1]=t[i] end end\n` +
    `${chunkVars.map((cv) => `_m(${cv})`).join('\n')}\n` +
    `local ${vOut}={}\n` +
    `local _bx = (bit32 and bit32.bxor) or function(a,b)\n` +
    `  local r,p=0,1\n` +
    `  while a>0 or b>0 do\n` +
    `    local ra,rb=a%2,b%2\n` +
    `    if ra~=rb then r=r+p end\n` +
    `    a,b,p=(a-ra)/2,(b-rb)/2,p*2\n` +
    `  end\n` +
    `  return r\n` +
    `end\n` +
    `for ${vIdx}=1,#${vData} do\n` +
    `  local k=${vKey}[((${vIdx}-1)%#${vKey})+1]\n` +
    `  ${vOut}[${vIdx}]=string.char(_bx(${vData}[${vIdx}],k))\n` +
    `end\n` +
    `local ${vFn}=(loadstring or load)(table.concat(${vOut}))\n` +
    `if not ${vFn} then error("AUREX Shield: runtime decode failed") end\n` +
    `return ${vFn}(...)\n` +
    `end)(...)`
  );
}

function obfuscateHtml(source, level = 'high') {
  const cleaned =
    level === 'standard'
      ? source.trim()
      : source
          .replace(/<!--[\s\S]*?-->/g, '')
          .replace(/\r?\n\s*/g, ' ')
          .replace(/>\s+</g, '><')
          .trim();

  const b64 = Buffer.from(cleaned, 'utf8').toString('base64');
  const reversed = b64.split('').reverse().join('');
  const vKey = Math.floor(Math.random() * 89) + 11;
  const vArr = reversed
    .split('')
    .map((ch) => (ch.charCodeAt(0) ^ vKey).toString(16).padStart(2, '0'))
    .join('');

  const fnName = randomIdent('_aurexInit', 5);
  const guardCode =
    level === 'maximum'
      ? `document.addEventListener('contextmenu',function(e){e.preventDefault();});document.addEventListener('keydown',function(e){if(e.key==='F12'||(e.ctrlKey&&e.shiftKey&&(e.key==='I'||e.key==='J'||e.key==='C'))||(e.ctrlKey&&e.key==='u')){e.preventDefault();}});`
      : '';

  return (
    `<!-- Protected by AUREX Hub HTML Shield v2.6 | Tier: ${level.toUpperCase()} | @aurexhub2026 -->\n` +
    `<script>(function(){${guardCode}` +
    `var _h="${vArr}",_k=${vKey};` +
    `function ${fnName}(){var _b="";for(var i=0;i<_h.length;i+=2){_b+=String.fromCharCode(parseInt(_h.substr(i,2),16)^_k);}` +
    `var _r=_b.split("").reverse().join("");` +
    `var _bin=atob(_r),_u=new Uint8Array(_bin.length);for(var j=0;j<_bin.length;j++){_u[j]=_bin.charCodeAt(j);}` +
    `var _html=new TextDecoder("utf-8").decode(_u);document.open();document.write(_html);document.close();}` +
    `${fnName}();})();</script>\n` +
    `<noscript>Please enable JavaScript to view this AUREX Hub protected page.</noscript>`
  );
}

function obfuscateCode(language, source, level = 'high') {
  const lang = String(language || 'lua').toLowerCase();
  const safeLevel = ['standard', 'high', 'maximum'].includes(level) ? level : 'high';
  if (!source || !String(source).trim()) {
    throw new Error('กรุณาวางโค้ดต้นฉบับก่อนทำการป้องกัน');
  }
  if (lang === 'lua') return obfuscateLua(String(source), safeLevel);
  if (lang === 'html') return obfuscateHtml(String(source), safeLevel);
  throw new Error('รองรับเฉพาะภาษา lua และ html');
}

module.exports = { obfuscateCode };
