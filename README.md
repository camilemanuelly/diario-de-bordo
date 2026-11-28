# Diário de Bordo — Controle de Escalas e Previsão de Ciclos

Aplicação web progressiva (**PWA Offline-First**) desenvolvida para o gerenciamento de escalas de trabalho embarcadas e portuárias, cálculo determinístico de saldo de folgas e projeção dinâmica de ciclos futuros.

O projeto foi concebido para resolver um problema real de logística operacional na navegação fluvial e marítima: acompanhar turnos alternados (como regimes `10x5`, `14x7`, `21x7`, `30x15` ou personalizados), contabilizar extensões de embarque não previstas em áreas sem sinal e projetar automaticamente os próximos períodos de descanso e retorno ao trabalho.

---

## Funcionalidades Principais

- **Arquitetura Offline-First Completa (Leitura e Escrita):** Persistência assíncrona local via **IndexedDB** (`diario_bordo_db`), geração de identificadores provisórios (`temp_UUID`) no cliente para lançamentos em alto-mar e mutação otimista (**Optimistic UI**) com atualização instantânea de métricas, calendário e tabela antes mesmo da resposta do servidor.
- **Motor de Sincronização em Segundo Plano (`Sync Engine`):** Processamento ordenado em fila FIFO (`sync_queue`) acionado automaticamente ao reconectar (`online`), no boot ou ao retornar à aba, com *exponential backoff* para quedas de rede, *crash recovery*, propagação automática de IDs definitivos (`BIGINT`) e detecção visual de conflitos de negócio (`Pendente` / `Conflito`).
- **Autenticação e Isolamento de Dados:** Cadastro, login e recuperação de senha via e-mail utilizando Supabase Auth, com políticas de segurança em nível de linha (**Row Level Security — RLS**) garantindo que cada tripulante acesse apenas os próprios registros.
- **Perfil e Configuração de Regime:** Gerenciamento de dados cadastrais (nome de exibição, patente/função fluvial, embarcação, empresa, data de admissão e foto de perfil redimensionada no navegador até 2 MB via Supabase Storage) e definição flexível da regra de escala (padrão `10x5`).
- **Cálculo Exato de Saldo de Folgas:** Contabilização automática dos dias trabalhados (`Porto` e `Embarque`), folgas geradas por aritmética inteira exata (sem resíduos de ponto flutuante IEEE-754), folgas usufruídas e saldo líquido em tempo real (`Atestado` é registrado sem descontar folgas nem contar como dia embarcado).
- **Calendário Mensal e Previsão Adaptativa:** Visualização mensal em datas civis puras (**UTC Zero-Time**, imune a desvios de fuso horário ou horário de verão) diferenciando períodos realizados (`Porto`, `Embarque`, `Folga` e `Atestado`) de projeções (`Prev. Trabalho` e `Prev. Folga`), com alerta de desembarque pendente e confirmação rápida para estender o embarque atual.
- **Histórico Operacional (CRUD):** Registro, edição e exclusão de períodos com cálculo automático de duração inclusiva e interface responsiva adaptada para dispositivos móveis.

---

## Arquitetura e Estrutura do Projeto

O front-end segue uma arquitetura modular em JavaScript puro (**ES Modules**), separando motor de cálculo, armazenamento assíncrono, sincronização e interface:

```text
diario-de-bordo/
├── .github/workflows/deploy.yml   # Pipeline CI/CD (executa testes e publica no GitHub Pages)
├── css/
│   └── styles.css                 # Estilos responsivos, variáveis CSS, modal e grid do calendário
├── js/
│   ├── app.js                     # Orquestração de estado, Optimistic UI e reconciliação 3-way
│   ├── config.js                  # Configurações do app, versão de cache, chaves do Supabase e patentes
│   ├── escalaEngine.js            # Motor puro de datas civis (UTC Zero-Time), saldo inteiro e previsões
│   ├── indexedDB.js               # Banco local assíncrono (stores: escalas, perfis e sync_queue)
│   ├── migracao.js                # Migração idempotente do localStorage legado para o IndexedDB
│   ├── storageCache.js            # Flags locais de sessão e preferências diárias por usuário
│   ├── supabaseClient.js          # Integração com Supabase Auth, Database, Storage e erros SQLSTATE
│   ├── syncEngine.js              # Fila FIFO assíncrona, exponential backoff e eventos de sync
│   └── ui.js                      # Renderização de componentes, badges de sync, calendário, modais e toasts
├── tests/
│   └── escalaEngine.test.js       # Suíte de testes unitários nativos com node:test (cenários e bordas)
├── index.html                     # Estrutura principal e registro do Service Worker
├── manifest.json                  # Manifesto PWA
├── service-worker.js              # Pré-cache completo (módulos locais + SDK Supabase) e shell offline
└── package.json                   # Script de execução dos testes (npm test)
```

### Tecnologias Utilizadas

- **Front-end & Offline-First:** HTML5, CSS3 (Grid Layout, Flexbox, variáveis CSS e design responsivo), JavaScript ES6+ modular (ES Modules), **IndexedDB** e **Service Worker** (pré-cache completo do app shell e do SDK `@supabase/supabase-js@2`).
- **Back-end as a Service (BaaS) — Supabase:**
  - **PostgreSQL:** Persistência relacional com *triggers* de cálculo de dias/timestamps, validação de intervalos, bloqueio de sobreposição operacional (`btree_gist` / SQLSTATE `23P01`) e auditoria de exclusões.
  - **Supabase Auth:** Gerenciamento de sessões, login e redefinição de senha.
  - **Supabase Storage:** Armazenamento de avatares isolados por UUID com limite de 2 MB e validação de formato (`JPEG`, `PNG`, `WebP`).
  - **Row Level Security (RLS):** Políticas granulares de acesso baseadas em `auth.uid()`.
- **Testes & CI/CD:** Testes unitários nativos com `node:test` / `node:assert/strict` cobrindo aritmética inteira, anos bissextos, timestamps ISO, atestados sobrepostos e IDs provisórios, com automação via GitHub Actions para publicação no GitHub Pages (HTTPS).

---

## Estrutura do Banco de Dados

### Banco Remoto (PostgreSQL / Supabase)

O esquema relacional utiliza três tabelas principais no schema `public`:

1. **`perfis`**: Armazena preferências e parâmetros de cálculo de cada usuário (`id`, `nome_exibicao`, `posto`, `embarcacao`, `empresa`, `data_admissao`, `dias_trabalho`, `dias_folga`, `avatar_url`, `updated_at`).
2. **`escalas`**: Armazena o histórico cronológico de movimentações (`id`, `user_id`, `tipo`, `data_inicio`, `data_fim`, `dias_totais`, `observacao`, `created_at`, `updated_at`), com restrição de exclusão (`EXCLUDE USING gist`) que impede sobreposição de datas entre `Porto`, `Embarque` e `Folga`.
3. **`escalas_auditoria_exclusao`**: Registra automaticamente via *trigger* (`AFTER DELETE`) os dados de períodos excluídos para rastreabilidade do próprio usuário.

### Banco Local no Navegador (`IndexedDB` — `diario_bordo_db`)

1. **`escalas`**: Espelho local dos registros do tripulante, incluindo lançamentos provisórios (`temp_UUID`), flags de sincronização (`sincronizado`) e marcação de conflitos (`erroNegocio`).
2. **`perfis`**: Cópia local dos dados cadastrais e da regra de escala ativa para cálculo offline imediato.
3. **`sync_queue`**: Fila persistente de mutações (`INSERT`, `UPDATE`, `DELETE`) indexada por `timestamp` e `status` (`pendente`, `processando`, `erro_negocio`).

---

## Como Executar Localmente

1. **Clone o repositório:**
   ```bash
   git clone https://github.com/camilemanuelly/diario-de-bordo.git
   cd diario-de-bordo
   ```

2. **Configure o Supabase:**
   - Crie um projeto no Supabase e aplique o script SQL de estrutura, *triggers*, RLS e bucket `avatars`.
   - No arquivo **`js/config.js`**, informe a `supabaseUrl` e a `supabaseKey` (Publishable / Anon Key) do seu projeto em `APP_CONFIG`.

3. **Execute os testes unitários (requer Node.js 20+):**
   ```bash
   npm test
   ```

4. **Inicie um servidor local:**
   - Abra o projeto com um servidor HTTP local (como `npx serve .` ou a extensão *Live Server* no VS Code) para que os ES Modules, o IndexedDB e o Service Worker funcionem corretamente.