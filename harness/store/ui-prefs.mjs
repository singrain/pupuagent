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

  /// 有新消息时发系统通知。默认开：小红点只有主动看 Dock 才知道，
  /// 而通知是这个人指定的提醒方式。
  notifications: true,

  /// 界面语言：system 跟随系统，其余是指定语言。
  ///
  /// 默认跟随系统：系统语言已经是他表达过的偏好，我们不该自作主张。
  /// 默认值和 white list 分开写，是因为两者的含义不一样：前者是“没选的时候用什么”，
  /// 后者是“什么值才算数”。
  locale: 'system',

  /// 分身用哪个模型。空表示跟随主对话；否则是已连接模型的 id。
  ///
  /// 存 id 不存模型名：模型名可以随手敲，敲错不报错，只会让分身静悄悄地用不了，
  /// 甚至退回主模型，用户还以为自己设过了。id 只能对上一个真连接过的东西。
  helperProfileId: '',
};

/// 枚举型偏好的合法取值。不在这里的一律不存：一个拼错的值会让界面
/// 回退到默认，而用户以为他设过了，下次又莫名其妙变回去。
const ENUMS = {
  themeMode: ['system', 'light', 'dark'],
  locale: ['system', 'zh-Hans', 'zh-Hant', 'en', 'es', 'pt', 'ja', 'ko'],
};

/// 这一项的值可不可以存。
///
/// 布尔项、枚举项、自由文本分开判：混在一个 typeof 里会把字符串当成“类型不对”
/// 默默丢掉，存了跟没存一样。之前分身用的模型就踩了这个：默认值是空字符串，
/// 既不是布尔也不在枚举表里，于是选了也存不进去，重启后永远是「跟主对话一样」。
const acceptable = (key, value) => {
  const fallback = DEFAULTS[key];
  if (typeof fallback === 'boolean') return typeof value === 'boolean';
  if (ENUMS[key]) return ENUMS[key].includes(value);
  // 其余是自由文本（比如分身用哪个模型）：只要是字符串就收，长度给个上限。
  return typeof fallback === 'string' && typeof value === 'string' && value.length <= 200;
};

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
      if (acceptable(key, clean[key])) this.values[key] = clean[key];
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
      if (acceptable(key, patch[key])) this.values[key] = patch[key];
    }
    await writeJson(this.path, this.values);
    return this.get();
  }
}
