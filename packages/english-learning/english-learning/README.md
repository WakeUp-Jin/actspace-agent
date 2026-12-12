# @actspace/english-learning

全局插件使用 `actspace.host.speechSettings` 取得语音设置和凭据入口。服务提取英文、排队和合成，客户端播放。试听入队后即返回状态，单个播放队列归发起连接所有。

合成后只向所属连接发 `speechReady`。客户端按 `readSpeech` 分块取回并核对 SHA-256，播放结束用 `finishSpeech` 报告结果。停止、失败、断开和超时均释放片段。

运行 `pnpm --filter @actspace/english-learning test`。合成测试使用本地替身。
