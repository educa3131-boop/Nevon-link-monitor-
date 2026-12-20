# Nevon Link Monitor

Aplicação web profissional para **monitorização de links** e **testes de carga autorizados**.
Simples, leve e funcional — **sem base de dados**, sem registo de utilizadores, sem pagamentos.

Todos os dados (configuração, estado e histórico) são guardados em **ficheiros JSON locais**,
com armazenamento persistente em disco (não depende do armazenamento temporário da Render).

---

## Funcionalidades

- **Painel administrativo único**, protegido por uma palavra-passe de administrador
  (variável de ambiente) e sessão segura com cookies `HttpOnly` + token CSRF.
- **Gestão de links** — até 3 links: adicionar, editar, remover, activar/desactivar,
  escolher quais são monitorizados e quais são destino dos testes de carga.
- **Motor de testes de carga** — até 1000 pedidos por execução, distribuídos de forma
  equilibrada por 2–3 destinos; concorrência, duração, intervalo entre pedidos e
  timeout configuráveis.
- **Controlo da execução** — Iniciar · Pausar · Retomar · Cancelar · Repetir teste.
- **Monitorização programada** — verificação automática dos links a cada 3 minutos
  (configurável), executada no servidor mesmo com o navegador fechado.
- **Testes agendados** (opcionais) — só executam quando activados **e** autorizados.
- **Histórico** — relatórios detalhados em JSON, exportação CSV (resumo e detalhe),
  remoção individual ou total do histórico.
- **Confiabilidade** — protecção contra tarefas duplicadas, recuperação de execuções
  interrompidas após reinício, limites de utilização e de segurança.

## Tecnologias

Node.js · Express · HTML · CSS · JavaScript · ficheiros JSON · pronto para a Render.

---

## Requisitos

- Node.js **18 ou superior**
- npm

## Instalação local

```bash
# 1. Obter o código
git clone https://github.com/<seu-utilizador>/Nevon-link-monitor-.git
cd Nevon-link-monitor-

# 2. Instalar dependências
npm install

# 3. Configurar variáveis de ambiente
cp .env.example .env
# edite .env e defina pelo menos ADMIN_PASSWORD e SESSION_SECRET

# 4. Iniciar
npm start
# a aplicação fica em http://localhost:3000
```

Para desenvolvimento com recarregamento automático: `npm run dev`.

## Variáveis de ambiente

| Variável | Obrigatória | Descrição |
|---|---|---|
| `ADMIN_PASSWORD` | Sim (produção) | Palavra-passe única de acesso ao painel |
| `SESSION_SECRET` | Sim (produção) | Segredo para assinar os cookies de sessão |
| `DATA_DIR` | Não | Directório de dados (por omissão `./data`) |
| `PORT` | Não | Porta HTTP (por omissão `3000`) |
| `NODE_ENV` | Recomendado | `production` em produção |
| `SECURE_COOKIES` | Recomendado | `true` em produção (cookies com atributo `Secure`) |
| `ALLOW_PRIVATE_TARGETS` | Não | `true` apenas em desenvolvimento: permite testar `localhost`/IPs privados. Por omissão `false` (bloqueio anti-SSRF) |

> Em desenvolvimento, se `ADMIN_PASSWORD` não estiver definida, é gerada uma palavra-passe
> temporária e mostrada na consola. Em produção, a aplicação **não arranca** sem as
> variáveis obrigatórias.

---

## Utilização

1. **Entrar** — aceda ao painel e introduza a palavra-passe de administrador.
2. **Links** — adicione até 3 links (nome + URL). Por link pode controlar:
   - *Activo* — o link está em uso;
   - *Monitorizar* — verificado automaticamente (por omissão a cada 3 minutos);
   - *Destino de testes* — pode ser seleccionado para testes de carga.
3. **Motor de Testes** — escolha 2 a 3 destinos, configure os parâmetros, confirme
   que possui **autorização dos proprietários dos destinos** e clique em *Iniciar*.
   Durante a execução pode **Pausar**, **Retomar**, **Cancelar** ou, no fim, **Repetir**.
4. **Painel** — indicadores reais: testes realizados, pedidos concluídos/falhados,
   latência média, taxa de sucesso, última execução e estado dos servidores.
5. **Histórico** — consulte relatórios (com percentis de latência, códigos de estado e
   erros), exporte CSV ou apague registos.
6. **Definições** — monitorização, testes agendados (com confirmação de autorização),
   configuração por omissão do motor e limites do sistema.

## Como funciona cada pedido do motor

1. Abre a ligação HTTP ao destino;
2. Recolhe a resposta (o corpo é drenado e descartado — não é guardado);
3. Mede a latência (início do pedido → fim da resposta);
4. Regista o resultado (código de estado, latência, sucesso/falha);
5. Encerra ou liberta a ligação (ligações reutilizadas durante o teste; agentes
   destruídos no fim da execução).

As respostas **3xx contam como OK** (os redirecções não são seguidos). A latência
estatística (média, p50, p95, p99) é calculada sobre os pedidos bem-sucedidos.

---

## Limites de segurança

| Limite | Valor |
|---|---|
| Links configurados | 3 |
| Pedidos por teste | 1000 |
| Concorrência máxima | 50 |
| Duração máxima do teste | 600 s |
| Intervalo entre pedidos | até 10 000 ms |
| Timeout de resposta | 500–30 000 ms |
| Testes activos em simultâneo | 1 (protecção contra duplicados) |
| Intervalo de segurança entre testes | 15 s |
| Testes por hora | 12 |
| Entradas de histórico | 100 (as mais antigas são removidas) |
| Destinos internos (SSRF) | Bloqueados por omissão (`ALLOW_PRIVATE_TARGETS=false`) |
| Tentativas de login | Bloqueio temporário após falhas consecutivas |
| Pedidos à API | 300/min por IP |

---

## Armazenamento de dados

```
data/
├── links.json          # links configurados
├── settings.json       # monitorização, motor, agendamento
├── status.json         # estado dos servidores (monitorização)
├── state.json          # estado do motor (recuperação, repetição)
└── history/
    ├── <id>.json           # relatório completo de cada teste
    └── inprogress-<id>.jsonl  # registo incremental durante a execução
```

- As escritas são **atómicas** (ficheiro temporário + rename) e serializadas.
- Durante cada teste, os pedidos são acrescentados a um ficheiro `.jsonl`.
  Se o servidor cair, na próxima arranque a execução é recuperada do histórico
  como **Interrompido**, com os resultados parciais reais.
- Não são guardados dados desnecessários: sem corpos de resposta, sem cabeçalhos,
  sem endereços IP de clientes.

## Publicação na Render

1. Faça push do projecto para o GitHub.
2. Na Render: **New → Web Service** (ou **New → Blueprint** e indique o `render.yaml`).
3. Build Command: `npm install` · Start Command: `npm start`.
4. Nas **Environment variables**, defina:
   - `ADMIN_PASSWORD` — palavra-passe forte do administrador;
   - `SESSION_SECRET` — segredo longo e aleatório;
   - `NODE_ENV=production`, `DATA_DIR=/var/data`, `SECURE_COOKIES=true`.
5. **Disco persistente** (obrigatório para não perder dados entre deploys):
   - no painel do serviço: **Disks → Attach Disk**, nome `nevon-data`,
     mount path `/var/data`, tamanho mínimo 1 GB;
   - ou use o `render.yaml` deste repositório (inclui a configuração do disco).
   - Nota: os discos exigem um plano pago (Starter ou superior).
6. Aceda ao URL atribuído e autentique-se com a palavra-passe definida.

> **Nota sobre o plano gratuito da Render:** sem disco persistente e com suspensão de
> serviços inactivos, o histórico não sobrevive a deploys e a monitorização não corre
> 24/7. Para operação contínua use uma instância paga com disco montado em `/var/data`.

## Estrutura do projecto

```
├── server.js            # ponto de entrada
├── src/
│   ├── config.js        # configuração e validação
│   ├── app.js           # aplicação Express (API + estáticos + segurança)
│   ├── auth.js          # palavra-passe, sessões HttpOnly, CSRF, anti-força-bruta
│   ├── rateLimit.js     # limitação de taxa por IP
│   ├── security.js      # validação de URLs e bloqueio anti-SSRF
│   ├── httpClient.js    # pedidos HTTP com medição de latência
│   ├── testEngine.js    # motor de testes (iniciar/pausar/retomar/cancelar/repetir)
│   ├── monitor.js       # monitorização programada (3 min)
│   ├── scheduler.js     # testes agendados autorizados
│   ├── linkStore.js     # gestão de links (JSON)
│   ├── settingsStore.js # definições (JSON)
│   ├── statusStore.js   # estado dos servidores (JSON)
│   ├── historyStore.js  # histórico, relatórios, CSV, recuperação
│   ├── stateStore.js    # estado operacional do motor
│   ├── storage.js       # escrita atómica em ficheiros JSON
│   ├── utils.js         # utilitários
│   └── routes/          # rotas da API
├── public/              # interface web (HTML/CSS/JS, sem dependências externas)
├── data/                # dados persistentes (criado em execução, não versionado)
├── render.yaml          # blueprint de implantação na Render
└── .env.example
```

## Uso responsável

O motor de testes de carga destina-se **exclusivamente** a testar destinos que **controla**
ou para os quais possui **autorização explícita** dos proprietários. A aplicação exige esta
confirmação antes de cada execução e aplica limites de segurança para não sobrecarregar os
servidores. O utilizador é o único responsável pelo uso legítimo da ferramenta.

## Licença

MIT
