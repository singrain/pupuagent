import path from 'node:path';

// Native file paths only. Space bundle names and HTTP routes stay POSIX.
export function absoluteHostPath(value, api = path) {
  if (typeof value !== 'string' || value.includes('\0') || !api.isAbsolute(value)) return false;
  if (api.sep !== '\\') return true;
  // A rooted Windows path without a drive depends on the process working directory.
  const normalized = value.replaceAll('/', '\\');
  return /^[a-z]:\\/i.test(normalized) || /^\\\\(?![?.]\\)[^\\]+\\[^\\]+/.test(normalized);
}

// Callers resolving filesystem authority must canonicalize links first.
export function insideHostPath(candidate, root, api = path) {
  if (!absoluteHostPath(candidate, api) || !absoluteHostPath(root, api)) return false;
  const relative = api.relative(root, candidate);
  return !api.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + api.sep);
}

// Manifests and skill archives travel between hosts. Keep their names portable.
export function portableRelativePath(value) {
  return typeof value === 'string' && !!value && !/^[\\/]|[\\:\0]/.test(value) &&
    !value.split('/').includes('..');
}
