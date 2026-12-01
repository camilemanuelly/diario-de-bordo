# 🚢 Diário de Bordo Fluvial

> **Aplicação Web Progressiva (PWA) Offline-First para Gestão Operacional de Escalas, Previsão de Rendições e Governança de Equipes no Transporte Fluvial.**

[![CI/CD](https://img.shields.io/github/actions/workflow/status/camilemanuelly/diario-de-bordo/ci.yml?branch=main&label=CI%2FCD)](https://github.com/camilemanuelly/diario-de-bordo/actions)
[![TypeScript](https://img.shields.io/badge/TypeScript-JSDoc%20Strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Tests](https://img.shields.io/badge/Tests-20%20Unit%20%2B%20E2E-16a34a)](https://playwright.dev/)
[![LGPD](https://img.shields.io/badge/LGPD-Art.%2011%20Compliant-0284c7)](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm)

---

## 📌 Visão Geral & Problema Resolvido

Na navegação fluvial da Região Norte, comboios e empurradores passam dias ou semanas operando em trechos sem sinal de telefonia ou internet móvel. Esse isolamento gera dois gargalos críticos na gestão operacional:

1. **Na ponta (Tripulante):** O aquaviário perde o controle preciso das suas datas de embarque, porto e folgas acumuladas, dependendo de anotações em papel ou mensagens dispersas.
2. **Em terra (Supervisão e RH):** A equipe administrativa não consegue prever com antecedência quem está atingindo o limite da escala, gerando rendições de emergência, custos extras com lanchas de apoio e divergências no saldo de descanso.

O **Diário de Bordo Fluvial** resolve esse cenário com arquitetura **100% Offline-First**: o tripulante registra seus períodos normalmente no celular sem conexão e, assim que o aparelho encontra sinal, a fila de sincronização reconcilia os dados de forma segura com o PostgreSQL/Supabase.

---

## 🚀 Principais Funcionalidades

### 📱 1. Operação do Tripulante (Offline-First)
- **Lançamentos sem internet:** Cadastro, edição e exclusão de períodos de *Porto*, *Embarque*, *Folga* e *Atestado* gravados localmente no IndexedDB.
- **Fila de Sincronização Resiliente (`sync_queue`):** Reconciliação Push-then-Pull com coalescência de mutações pendentes, identificação provisória (`temp_UUID`) e tratamento de conflitos de datas (`btree_gist`).
- **Motor de Cálculos Civis em UTC:** Aritmética inteira sem erro de ponto flutuante (IEEE-754) e datas civis imunes a deslocamento de fuso horário, com suspensão automática de ciclo durante atestados médicos.

### 🚨 2. Visão da Frota & Radar de Rendições
- **Radar de Rendições (7 e 15 dias):** Destaca automaticamente tripulantes com embarque vencendo nos próximos 7 dias (rendições urgentes) e entre 8 e 15 dias (planejamento logístico).
- **Disponíveis em Terra:** Lista tripulantes que estão em folga e concluindo o ciclo de descanso regulamentar para substituição imediata.
- **Boletim Semanal em 1 Clique:** Botão *Copiar Resumo da Semana* que gera um relatório formatado pronto para colar no WhatsApp da supervisão e operações.

### 🛡️ 3. Governança Corporativa & LGPD (Art. 11)
- **Hierarquia Multi-Tenant em 3 Níveis:**
  - **Admin da Organização (`admin_org`):** Painel administrativo *Equipe e Permissões* para promover ou alterar papéis de acesso (`Tripulante`, `Comandante`, `RH` ou `Admin`) diretamente pela interface, com busca instantânea e trava contra auto-rebaixamento.
  - **Gestão Operacional (`rh` / `comandante`):** Acesso consolidado à Visão da Frota, Radar de Rendições e Resumo Semanal.
  - **Tripulante (`tripulante`):** Acesso restrito à própria caderneta de escalas e previsões.
- **Sigilo Médico (LGPD Art. 11):** Mascaramento automático de observações clínicas em registros de *Atestado* nas views gerenciais compartilhadas (`vw_escalas_frota`).

---

## 🛠️ Stack Tecnológica

| Camada | Tecnologias Utilizadas |
| :--- | :--- |
| **Frontend / PWA** | Vanilla JavaScript (ES6+ Modules), HTML5 semântico, CSS3 responsivo, Service Worker |
| **Persistência Local** | IndexedDB nativo (`escalas`, `perfis`, `sync_queue`) + cache de sessão |
| **Backend & Banco** | Supabase, PostgreSQL, Row Level Security (RLS), `btree_gist`, Views e Functions |
| **Tipagem Estática** | TypeScript (`tsc --noEmit`) via JSDoc estrito (`// @ts-check`) |
| **Qualidade & Testes** | Node.js Test Runner (20 testes unitários) e Playwright (testes E2E offline/online) |
| **CI / CD** | GitHub Actions (typecheck, testes unitários, E2E e deploy contínuo) |

---

## 🧪 Qualidade de Código & Testes Automatizados

```bash
# 1. Verificação estática de tipos (TypeScript / JSDoc)
npm run typecheck

# 2. Execução dos 20 testes unitários determinísticos
npm test

# 3. Execução dos testes End-to-End (Playwright)
npx playwright test
```

**Cenários cobertos pela suíte de testes:**
- Aritmética inteira em escalas simétricas e assimétricas (`10x5`, `20x10`, `30x15`, `21x7`, `14x6`).
- Travessia de virada de mês, virada de ano e anos bissextos em UTC sem desvio de fuso.
- Suspensão de contagem e congelamento de ciclo por múltiplos atestados sobrepostos.
- Classificação do Radar de Rendições (7 dias, 15 dias, disponíveis em terra e contagem sigilosa de atestados).
- Fluxo E2E completo de criação offline, coalescência na `sync_queue`, reconciliação na reconexão e resolução de conflitos do servidor.

---

## 📂 Arquitetura do Projeto

```text
diario-de-bordo/
├── index.html                   # Estrutura semântica da aplicação e painéis de gestão
├── manifest.json                # Manifesto PWA para instalação em dispositivos móveis
├── service-worker.js            # Cache offline de assets estáticos
├── css/
│   └── styles.css               # Design system responsivo e temas de status
├── js/
│   ├── config.js                # Configurações públicas e constantes operacionais
│   ├── supabaseClient.js        # Comunicação com Auth, Storage, RPCs e Views do Supabase
│   ├── indexedDB.js             # Persistência local transacional e fila de sincronização
│   ├── storageCache.js          # Utilitários de estado leve por usuário
│   ├── migracao.js              # Migração segura de legado para IndexedDB
│   ├── syncEngine.js            # Motor de sincronização Push-then-Pull com backoff
│   ├── escalaEngine.js          # Motor puro de cálculo temporal, folgas e radar da frota
│   ├── ui.js                    # Renderização de DOM, micro-interações e sanitização XSS
│   └── app.js                   # Orquestração de sessão, eventos e fluxo offline-first
├── migrations/                  # Scripts SQL de schema, RLS, views e governança
├── tests/
│   ├── escalaEngine.test.js     # 20 testes unitários determinísticos
│   └── offline-sync.spec.js     # Suíte E2E no Playwright
└── .github/workflows/           # Pipeline de CI/CD
```

---

## 👩‍💻 Autora

**Camile Manuelly Nunes**  
Estudante de Engenharia de Software | Apoio Operacional, Dados & Soluções Digitais  
- Belém – PA • `camilenunes650@gmail.com`  
- GitHub: [@camilemanuelly](https://github.com/camilemanuelly)