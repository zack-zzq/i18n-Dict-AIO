# i18n-Dict AIO

[![Build and Publish Docker Images](https://github.com/zack-zzq/i18n-Dict-AIO/actions/workflows/docker-publish.yml/badge.svg)](https://github.com/zack-zzq/i18n-Dict-AIO/actions/workflows/docker-publish.yml)

Minecraft 模组翻译词典一体化服务。自动同步 [VM-Chinese-translate-group/i18n-Dict-Extender](https://github.com/VM-Chinese-translate-group/i18n-Dict-Extender) 的最新词典数据，并提供美观的 Web 搜索界面。

## 架构

| 层 | 技术 | 说明 |
|---|---|---|
| **Worker** | Python 3.12 | 定时拉取 GitHub Release 中的 `Dict-Sqlite.db`，导入 PostgreSQL |
| **Database** | PostgreSQL 17 | 存储词典数据，提供 `pg_trgm` 模糊搜索 |
| **WebUI** | Node.js + Express | 暗色主题搜索界面，支持中英文模糊搜索 |

## 快速部署

### 1. 使用预构建镜像（推荐）

```bash
# 克隆仓库（仅需 db/init.sql 和 compose 文件）
git clone https://github.com/zack-zzq/i18n-Dict-AIO.git
cd i18n-Dict-AIO

# 复制并编辑环境变量
cp .env.example .env

# 仅启动 Worker + 数据库
docker compose -f docker-compose.deploy.yml up -d

# 启动全部服务（含 WebUI）
docker compose -f docker-compose.deploy.yml --profile webui up -d
```

### 2. 本地构建

```bash
git clone https://github.com/zack-zzq/i18n-Dict-AIO.git
cd i18n-Dict-AIO

cp .env.example .env

# 仅启动 Worker + 数据库
docker compose up -d

# 启动全部服务（含 WebUI）
docker compose --profile webui up -d
```

## 配置

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `POSTGRES_USER` | `postgres` | 数据库用户名 |
| `POSTGRES_PASSWORD` | `postgres` | 数据库密码 |
| `POSTGRES_DB` | `i18n_dict` | 数据库名 |
| `SYNC_INTERVAL` | `3600` | 同步间隔（秒） |
| `GITHUB_TOKEN` | 空 | GitHub Token，可提高 API 速率限制 |
| `WEBUI_PORT` | `3000` | WebUI 端口 |
| `GOTIFY_URL` | 空 | Gotify 服务器地址（如 `https://gotify.example.com`） |
| `GOTIFY_TOKEN` | 空 | Gotify Application Token |
| `GOTIFY_TITLE_TEMPLATE` | `[i18n-Dict] {status}` | 通知标题模板，支持 `{status}` `{tag}` `{timestamp}` 占位符 |
| `GOTIFY_PRIORITY` | `5` | Gotify 消息优先级（失败通知固定为 8） |

## 查看日志

```bash
# Worker 日志
docker compose logs -f worker

# 全部日志
docker compose logs -f
```

## 数据来源

词典数据源自 [CFPA 社区翻译项目](https://github.com/CFPAOrg/Minecraft-Mod-Language-Package) 及 [i18n-Dict-Extender](https://github.com/VM-Chinese-translate-group/i18n-Dict-Extender)。

词典数据采用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) 授权。本项目代码采用 [MIT](LICENSE) 许可。
