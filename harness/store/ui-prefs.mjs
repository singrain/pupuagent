import { join } from 'node:path';
import { readJson, writeJson } from '../store.mjs';

/// 界面偏好：只影响怎么显示，不影响模型怎么回答。
///
/// 单独一张表，不塞进配置里。配置那份是「连接到哪个模型」——换掉它整轮对话就换了个
/// 大脑；而「要不要显示思考过程」是同一个大脑的显示方式，混在一起以后分不清哪条改动
/// 会让对话行为变样。
///
/// 默认值就写在 DEFAULTS 里，别在别处再写一份默认：两处默认值迟早会分叉。
const DEFAULTS = {
  /// 显示模型的思考过程。默认关：默认打开会让每条回复凭空多出一大段字，
  /// 而大多数人大多数时候只想要答案。
  showReasoning: false,

  /// 外观：system 跟随系统 / light 浅色 / dark 深色。
  ///
  /// 默认跟随系统——用户没选过的时候，跟着 macOS 走是他已经表达过的偏好。
  themeMode: 'system',
};

/// themeMode 允许的取值。列表外的东西一律不存：一个拼错的值会让界面
/// 回退到默认，而用户以为他设过了，下次又莫名其妙变回去。
const THEME_MODES = ['system', 'light', 'dark'];

export class UiPrefs {
  constructor(root) {
    this.path = join(root, 'ui-prefs.json');
    this.values = { ...DEFAULTS };
  }

  async init() {
    const saved = await readJson(this.path, {});
    const clean = saved && typeof saved === 'object' ? saved : {};
    // 逐项覆盖而不是整体替换：以后加新偏好时，老文件里没有那一项也能拿到默认值。
    this.values = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      // 布尔项和枚举项的校验分开写：混在一个 typeof 里会把字符串当成
      // “类型不对”默默丢掉，存了跟没存一样。
      if (typeof DEFAULTS[key] === 'boolean') {
        if (typeof clean[key] === 'boolean') this.values[key] = clean[key];
      } else if (key === 'themeMode') {
        if (THEME_MODES.includes(clean[key])) this.values[key] = clean[key];
      }
    }
    return this;
  }

  get() {
    return { ...this.values };
  }

  /// 只接受 DEFAULTS 里有的键，并且只接受布尔值。
  ///
  /// 陌生键直接忽略而不是写进去：一次前端改名或者手误就会在文件里留一条永远没人读的
  /// 垃圾，过几个月谁也说不清它是什么。
  async set(patch) {
    if (!patch || typeof patch !== 'object') return this.get();
    for (const key of Object.keys(DEFAULTS)) {
      if (typeof DEFAULTS[key] === 'boolean') {
        if (typeof patch[key] === 'boolean') this.values[key] = patch[key];
      } else if (key === 'themeMode') {
        if (THEME_MODES.includes(patch[key])) this.values[key] = patch[key];
      }
    }
    await writeJson(this.path, this.values);
    return this.get();
  }
}
