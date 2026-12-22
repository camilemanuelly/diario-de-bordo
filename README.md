# Diário de Bordo

Aplicação web instalável no celular (PWA) feita para ajudar tripulantes e equipes de operação fluvial a registrar escalas de trabalho, calcular folgas e acompanhar previsões de desembarque mesmo quando o barco fica dias sem sinal de internet.

## Por que eu fiz este projeto

Na navegação fluvial da Região Norte, comboios e empurradores passam vários dias em trechos de rio sem telefone nem internet móvel. No dia a dia, isso acaba gerando dois problemas bem comuns:

1. Para quem está embarcado: fica difícil controlar de cabeça quantos dias de bordo foram cumpridos, quantas folgas foram acumuladas e quando deve ser o próximo desembarque, principalmente quando há atestado médico ou mudança de escala no meio do ciclo.
2. Para quem acompanha em terra (comandantes, RH e supervisão): sem uma visão organizada da frota, fica mais fácil acontecer rendição de última hora ou erro no saldo de folgas.

A ideia do Diário de Bordo foi criar uma aplicação simples de usar no celular que continua funcionando sem internet. O tripulante lança os períodos normalmente, tudo fica salvo no próprio aparelho usando IndexedDB e, assim que o sinal volta, a aplicação envia as alterações para o banco no Supabase.

## O que o sistema faz hoje

### Para o tripulante (funciona offline)
- Cadastro, edição e exclusão de lançamentos de Porto, Embarque, Folga e Atestado.
- Cálculo automático de dias trabalhados, folgas acumuladas, folgas usufruídas e saldo, funcionando com escalas configuráveis no perfil (por padrão 10x5, mas também aceita outras proporções como 14x6, 21x7 ou 30x15).
- Calendário mensal com destaque do dia atual e previsão da próxima folga e do retorno ao trabalho.
- Atestado médico pausa a contagem do ciclo de trabalho/folga sem apagar o registro operacional do dia.
- Fila de sincronização local (`sync_queue`): se o usuário criar e editar o mesmo registro sem internet, a fila junta as mudanças antes de enviar. Se der conflito de datas no servidor, a tela mostra o aviso para corrigir e reenviar.
- Controle entre abas com Web Locks API para evitar envio duplicado quando o aplicativo está aberto em mais de uma aba.
- Logout seguro para aparelhos compartilhados: limpa os dados locais no IndexedDB e remove o token de sessão salvo no navegador mesmo quando o usuário sai sem internet.
- Recuperação de senha por e-mail e edição de perfil com foto (avatar salvo em bucket privado com URL assinada).

### Para gestores da frota (`comandante`, `rh` e `admin_org`)
- Visão da Frota com filtro por embarcação e por tipo de lançamento.
- Radar de Rendições dividido em: rendições urgentes (até 7 dias), planejamento (8 a 15 dias) e tripulantes disponíveis em terra.
- Botão para copiar um resumo da semana já formatado para colar no WhatsApp.
- Proteção de dados sensíveis (LGPD, Art. 11): as observações de registros do tipo Atestado são ocultadas na consulta da frota (`fn_listar_escalas_frota`), exibindo apenas que há sigilo médico.

### Para administradores da organização (`admin_org`)
- Painel "Equipe e Permissões" para buscar colaboradores e alterar o papel de acesso (`tripulante`, `comandante`, `rh` ou `admin_org`).
- Trava tanto na interface quanto no banco de dados (RLS) para impedir auto-rebaixamento e alteração indevida de usuários de outras organizações.

## Tecnologias usadas

- **Front-end:** HTML5, CSS3 responsivo e JavaScript puro com ES Modules (sem framework).
- **PWA e modo offline:** Service Worker (`service-worker.js`), Manifesto (`manifest.json`) e IndexedDB nativo do navegador.
- **Back-end e banco de dados:** Supabase (Auth, Storage e PostgreSQL) com políticas RLS, restrição `btree_gist` contra sobreposição de datas, funções SQL e migrations versionadas (`000` a `006`).
- **Segurança no navegador:** Content Security Policy (CSP) sem `unsafe-inline` em estilos, `form-action 'self'` e SDK do Supabase com versão fixada e hash de integridade (SRI).
- **Acessibilidade:** navegação por teclado no calendário, controle de foco (`focus trap` e `inert`) no modal de cadastro e rótulos ARIA nos controles.
- **Qualidade e testes:** TypeScript (`tsc --noEmit`) checando arquivos JS via JSDoc com `strictNullChecks`, testes unitários com o runner nativo do Node.js, testes ponta a ponta (E2E) com Playwright e validação automática das migrations SQL.
- **CI/CD:** GitHub Actions (`.github/workflows/deploy.yml`) que valida migrations, roda typecheck, testes unitários, testes E2E e publica no GitHub Pages apenas a pasta `dist/` com os arquivos públicos do site.

## Estrutura de pastas

```text
diario-de-bordo/
├── index.html                           # Tela principal, formulários, calendário e painéis
├── manifest.json                        # Configuração para instalar o app no celular (PWA)
├── service-worker.js                    # Cache dos arquivos estáticos para abrir sem internet
├── icon-192.png / icon-512.png          # Ícones do aplicativo
├── css/
│   └── styles.css                       # Estilos responsivos (desktop e celular)
├── js/
│   ├── config.js                        # Configurações públicas do app e lista de patentes
│   ├── supabaseClient.js                # Chamadas de autenticação, banco, RPCs e storage
│   ├── indexedDB.js                     # Banco local no navegador (perfis, escalas e sync_queue)
│   ├── storageCache.js                  # Flags leves de interface e limpeza no logout
│   ├── migracao.js                      # Migração de dados antigos do localStorage para o IndexedDB
│   ├── syncEngine.js                    # Fila de sincronização offline/online com retry e Web Locks
│   ├── escalaEngine.js                  # Regras de negócio: cálculo de dias, folgas, previsões e radar
│   ├── ui.js                            # Renderização da tela, modais, acessibilidade e escape HTML
│   └── app.js                           # Arquivo principal que conecta eventos, sessão e sync
├── migrations/
│   ├── 000_schema_inicial_perfis_escalas.sql
│   ├── 001_blindagem_e_integridade.sql
│   ├── 002_multiusuario_rls_e_avatars.sql
│   ├── 003_security_invoker_e_rls_admin.sql
│   ├── 004_storage_hardening_e_indices.sql
│   ├── 005_hardening_frota_rpc_membros_storage.sql
│   └── 006_limites_consistencia_e_auditoria.sql
├── tests/
│   ├── escalaEngine.test.js             # Testes das regras de escala, datas, atestados e radar
│   ├── pwaCsp.test.js                   # Testes de cache do PWA, versão/SRI do SDK e CSP
│   ├── storageCache.test.js             # Testes de limpeza local e remoção de tokens no logout
│   ├── supabaseClient.test.js           # Testes de validação de avatar, reset de senha e signOut
│   └── e2e/
│       └── offline-sync.spec.js         # 12 testes E2E (14 cenários) no Playwright
├── .github/
│   ├── scripts/validate-migrations.mjs  # Valida ordem e regras de segurança das migrations SQL
│   └── workflows/deploy.yml             # Pipeline de testes e publicação no GitHub Pages
├── package.json
├── playwright.config.js
└── tsconfig.json
```

## Como rodar o projeto localmente

Pré-requisitos: Node.js 20 ou superior e Python 3 (usado para subir um servidor local simples nos testes E2E, ou qualquer servidor HTTP estático de sua preferência).

1. Clone o repositório e instale as dependências de desenvolvimento:

```bash
git clone https://github.com/camilemanuelly/diario-de-bordo.git
cd diario-de-bordo
npm install
```

2. Para abrir a aplicação localmente no navegador:

```bash
python3 -m http.server 4173 --bind 127.0.0.1
```

Depois acesse `http://127.0.0.1:4173`.

Obs.: o arquivo `js/config.js` aponta para um projeto Supabase com chave pública (`publishable key`). Se quiser usar seu próprio banco Supabase, aplique os scripts da pasta `migrations/` em ordem numérica (`000` até `006`) no SQL Editor do Supabase e troque a URL e a chave em `js/config.js`.

## Como rodar os testes e validações

```bash
# 1. Validar ordem e segurança das migrations SQL
node .github/scripts/validate-migrations.mjs

# 2. Verificar tipagem JS via JSDoc (TypeScript)
npm run typecheck

# 3. Rodar os 42 testes unitários
npm run test:unit

# 4. Instalar o Chromium do Playwright (apenas na primeira vez) e rodar os testes E2E
npx playwright install chromium
npm run test:e2e
```

Resumo do que a suíte de testes verifica:
- **42 testes unitários:** cálculo de folgas em escalas simétricas e assimétricas, anos bissextos (incluindo registros de 366 dias e teto máximo de 366 dias), congelamento de ciclo com atestados, validação de sobreposição de datas, classificação do Radar de Rendições, sincronização da versão de cache do PWA, hash SRI e CSP, limpeza de tokens no logout, ordem segura de upload/limpeza de avatar e proteção contra path traversal.
- **12 testes E2E (14 cenários no Playwright):** criação e edição offline, união de operações na fila (`sync_queue`), envio antes da leitura na reconexão, resolução de conflito `23P01`, sincronização entre duas abas com Web Lock, edição durante envio em andamento, logout offline, recuperação de senha, sessão expirada (`401`), painel da frota com sigilo LGPD, painel admin e acessibilidade por teclado/foco no modal.

## O que aprendi construindo este projeto

Mesmo estando no início do curso de Engenharia de Software, desenvolver este projeto na prática me ajudou a entender conceitos importantes além do básico de HTML, CSS e JavaScript:
- Como separar regras de negócio (`escalaEngine.js`) da manipulação de tela (`ui.js`) para conseguir escrever testes unitários de verdade.
- Como lidar com datas sem depender do fuso horário do aparelho e evitar erros de arredondamento.
- Como pensar em cenários reais de falha: falta de internet, duas abas abertas ao mesmo tempo, sessão expirada e uso de celular compartilhado.
- Como proteger dados no próprio banco de dados com Row Level Security (RLS), funções `SECURITY DEFINER` e cuidados com privacidade (LGPD), em vez de confiar apenas na interface.

## Autora

**Camile Manuelly Nunes**  
Estudante de Engenharia de Software
- Belém - PA
- E-mail: `camilenunes650@gmail.com`
- GitHub: [@camilemanuelly](https://github.com/camilemanuelly)