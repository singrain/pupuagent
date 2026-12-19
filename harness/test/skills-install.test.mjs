import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Skills, parseFrontmatter } from '../store/skills.mjs';
import { locateSkillDir, fetchSkillBundle, searchSkills } from '../skills-registry.mjs';
import { searchAbilities } from '../ability-search.mjs';
import { AbilityCenter } from '../channels/ability-center.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});

async function store() {
  const root = await mkdtemp(join(tmpdir(), 'pupu-skill-'));
  const skills = new Skills(root);
  await skills.init();
  return { root, skills };
}

test('frontmatter 的单行和折叠写法都能读', () => {
  assert.deepEqual(parseFrontmatter('---\nname: a\ndescription: 一句话\n---\n正文').meta,
    { name: 'a', description: '一句话' });
  assert.equal(parseFrontmatter('---\nname: a\ndescription: >\n  第一行\n  第二行\n---\n正文').meta.description,
    '第一行 第二行');
});

test('没有 frontmatter 的正文原样返回', () => {
  const { meta, body } = parseFrontmatter('# 标题\n内容');
  assert.deepEqual(meta, {});
  assert.equal(body, '# 标题\n内容');
});

test('按后缀定位 skill 目录，不依赖固定前缀', () => {
  const tree = [
    { type: 'blob', path: 'plugins/x/skills/demo/SKILL.md' },
    { type: 'blob', path: 'plugins/x/skills/demo/scripts/run.py' },
  ];
  assert.equal(locateSkillDir(tree, 'demo'), 'plugins/x/skills/demo');
  assert.equal(locateSkillDir(tree, 'missing'), null);
});

test('搜索解析出 id、仓库和安装量', async () => {
  const fetchImpl = async () => json({ skills: [
    { id: 'o/r/demo', source: 'o/r', skillId: 'demo', name: 'demo', installs: 42 },
    { id: 'o/r/demo', source: 'o/r', skillId: 'demo', name: 'demo', installs: 42 },
  ] });
  const items = await searchSkills('demo', { fetchImpl });
  assert.equal(items.length, 1, '同一条不该出现两次');
  assert.equal(items[0].installs, 42);
});

test('搜索太短直接拒绝', async () => {
  await assert.rejects(() => searchSkills('a', { fetchImpl: async () => json({}) }), /SKILLS_QUERY_TOO_SHORT/);
});

test('下载整包：列树、取文件、标出脚本', async () => {
  const fetchImpl = async url => {
    if (url.includes('/git/trees/')) {
      return json({ tree: [
        { type: 'blob', path: 'skills/demo/SKILL.md', size: 20 },
        { type: 'blob', path: 'skills/demo/scripts/run.py', size: 10 },
        { type: 'blob', path: 'skills/demo/logo.png', size: 10 },
      ] });
    }
    if (url.endsWith('/SKILL.md')) return new Response('---\nname: demo\n---\n正文');
    if (url.endsWith('/run.py')) return new Response('print(1)');
    return new Response('', { status: 404 });
  };
  const bundle = await fetchSkillBundle('o/r', 'demo', { fetchImpl });
  const paths = bundle.listing.map(item => item.path);
  assert.deepEqual(paths.sort(), ['SKILL.md', 'scripts/run.py']);
  // png is not text: we install readable things.
  assert.equal(paths.includes('logo.png'), false);
  assert.equal(bundle.listing.find(item => item.path === 'scripts/run.py').script, true);
});

test('下载拒绝非 owner/repo 和非法目录名', async () => {
  const fetchImpl = async () => json({ tree: [] });
  await assert.rejects(() => fetchSkillBundle('not-a-repo', 'demo', { fetchImpl }), /SKILL_BAD_ID/);
  await assert.rejects(() => fetchSkillBundle('o/r', '../etc', { fetchImpl }), /SKILL_BAD_ID/);
});

test('仓库里没有这个 skill 时报找不到', async () => {
  const fetchImpl = async url => url.includes('/git/trees/')
    ? json({ tree: [{ type: 'blob', path: 'other/SKILL.md', size: 5 }] })
    : new Response('', { status: 404 });
  await assert.rejects(() => fetchSkillBundle('o/r', 'demo', { fetchImpl }), /SKILL_NOT_FOUND/);
});

test('装上之后能读到正文，占位符换成了实际目录', async () => {
  const { root, skills } = await store();
  await skills.install({ id: 'demo', files: [
    { path: 'SKILL.md', text: '---\nname: demo\ndescription: 测试\n---\n跑 ${CLAUDE_SKILL_DIR}/scripts/x.py' },
    { path: 'scripts/x.py', text: 'print(1)' },
  ] });
  const read = await skills.read('demo');
  assert.equal(read.title, 'demo');
  assert.ok(read.body.includes(join(root, 'skills', 'demo', 'scripts', 'x.py')), '占位符应该换成实际路径');
  assert.equal(read.body.includes('${CLAUDE_SKILL_DIR}'), false);
});

test('PUPU_SKILL_DIR 也认', async () => {
  const { root, skills } = await store();
  await skills.install({ id: 'demo', files: [
    { path: 'SKILL.md', text: '跑 ${PUPU_SKILL_DIR}/a.sh' },
  ] });
  const read = await skills.read('demo');
  assert.ok(read.body.includes(join(root, 'skills', 'demo', 'a.sh')));
});

test('安装拒绝越界路径', async () => {
  const { skills } = await store();
  await assert.rejects(() => skills.install({ id: 'demo', files: [
    { path: 'SKILL.md', text: 'x' },
    { path: '../escape.txt', text: 'x' },
  ] }), /SKILL_BAD_PATH/);
  // Absolute path: must include SKILL.md or SKILL_NO_ENTRY intercepts before path checks.
  await assert.rejects(() => skills.install({ id: 'demo', files: [
    { path: 'SKILL.md', text: 'x' },
    { path: '/etc/passwd', text: 'x' },
  ] }), /SKILL_BAD_PATH/);
});

test('没有 SKILL.md 不算一个 skill', async () => {
  const { skills } = await store();
  await assert.rejects(() => skills.install({ id: 'demo', files: [{ path: 'a.md', text: 'x' }] }), /SKILL_NO_ENTRY/);
});

test('列表、文件清单、删除', async () => {
  const { skills } = await store();
  await skills.install({ id: 'demo', files: [
    { path: 'SKILL.md', text: '---\nname: 演示\n---\n正文' },
    { path: 'scripts/a.py', text: 'x' },
  ] });
  const list = await skills.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].title, '演示');
  const files = await skills.files('demo');
  assert.equal(files.find(item => item.path === 'scripts/a.py').script, true);
  await skills.remove('demo');
  assert.equal((await skills.list()).length, 0);
});

test('删不存在的报找不到，不静默成功', async () => {
  const { skills } = await store();
  await assert.rejects(() => skills.remove('nope'), /SKILL_NOT_FOUND/);
});

test('聚合搜索：一个源挂了仍然返回另一个', async () => {
  const fetchImpl = async url => {
    if (url.includes('skills.sh')) return json({ skills: [{ id: 'o/r/demo', source: 'o/r', skillId: 'demo', name: 'demo', installs: 5 }] });
    throw new Error('network down');
  };
  const { results, failed } = await searchAbilities('demo', { fetchImpl });
  assert.deepEqual(failed, ['mcp']);
  assert.equal(results.length, 1);
  assert.equal(results[0].kind, 'skill');
});

test('聚合搜索：两个源都挂才报错', async () => {
  const fetchImpl = async () => { throw new Error('network down'); };
  await assert.rejects(() => searchAbilities('demo', { fetchImpl }), /SEARCH_UNREACHABLE/);
});

test('聚合搜索：同分时 MCP 排在前面', async () => {
  const fetchImpl = async url => {
    if (url.includes('skills.sh')) return json({ skills: [{ id: 'o/r/demo', source: 'o/r', skillId: 'demo', name: 'demo', installs: 9 }] });
    return json({ servers: [{ server: { name: 'io.github.o/demo', title: 'demo', description: '', version: '1', remotes: [{ url: 'https://x' }] } }] });
  };
  const { results } = await searchAbilities('demo', { fetchImpl });
  assert.equal(results[0].kind, 'mcp');
});

test('能力列表里外部能力的来源按 kind 取，内置的不带来源标签', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-ability-'));
  const center = new AbilityCenter(root);
  await center.init();
  center.registerExternal([
    { id: 'mcp:github', serverId: 'github', kind: 'mcp', title: 'GitHub' },
    { id: 'skill:demo', kind: 'skill', title: '演示' },
  ]);
  const state = center.list();
  const mcp = state.items.find(item => item.id === 'mcp:github');
  const skill = state.items.find(item => item.id === 'skill:demo');
  const builtin = state.items.find(item => item.id === 'memory');
  assert.equal(mcp.source, 'MCP');
  assert.equal(skill.source, 'Skill');
  assert.equal(builtin.source, 'Pupu 内置');
});

test('注册外部能力时没写 kind 的按 mcp 算', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-ability-'));
  const center = new AbilityCenter(root);
  await center.init();
  center.registerExternal([{ id: 'mcp:legacy', title: '旧数据' }]);
  assert.equal(center.list().items.find(item => item.id === 'mcp:legacy').source, 'MCP');
});

test('装东西的入口不在能力列表里，但工具照常归属和开关', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-ability-'));
  const center = new AbilityCenter(root);
  await center.init();
  const ids = center.list().items.map(item => item.id);
  // They are how to install, not what it can do; showing them implies an ability.
  assert.equal(ids.includes('mcp'), false);
  assert.equal(ids.includes('skills'), false);
  // The tool still needs its group for chat installs.
  assert.equal(center.abilityFor({ name: 'mcp_install' })?.id, 'mcp');
  assert.equal(center.abilityFor({ name: 'skill_install' })?.id, 'skills');
  // The switch still works.
  assert.equal(center.enabled('skills'), true);
});

test('装进来的 Skill 仍然显示在列表里', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-ability-'));
  const center = new AbilityCenter(root);
  await center.init();
  center.registerExternal([{ id: 'skill:demo', kind: 'skill', title: '演示' }]);
  // What's hidden is the Skill management entry, not the user's skills.
  const item = center.list().items.find(entry => entry.id === 'skill:demo');
  assert.ok(item);
  assert.equal(item.source, 'Skill');
});

test('top-level skill folders and standalone root manifests are discoverable', async () => {
  assert.equal(locateSkillDir([{type:'blob',path:'aihot/SKILL.md'}], 'aihot'), 'aihot');
  const fetchImpl = async url => url.includes('/git/trees/')
    ? Response.json({tree:['SKILL.md','references/info.md','.github/workflows/ci.yml','other/SKILL.md'].map(path=>({type:'blob', path}))})
    : new Response('example');
  const result = await fetchSkillBundle('org/news','news',{fetchImpl});
  assert.deepEqual(result.files.map(f => f.path), ['SKILL.md','references/info.md']);
  await assert.rejects(fetchSkillBundle('org/news','missing',{fetchImpl}), /SKILL_NOT_FOUND/);
});
