# Como reproduzir as verificações

Este diretório fica em uma branch de apoio do fork. Cada teste compara a revisão `88a9b83` de `celobytes/DaUmBlock` com uma proposta independente. As quatro versões exatas estão em [reproduzir.sh](reproduzir.sh).

Os testes usam dados de exemplo e dispensam a placa. O navegador recebe respostas simuladas e rejeita URLs fora das rotas de teste. O teste dos formulários de rede executa os dois handlers C++ com Wi-Fi e armazenamento em memória.

## Execução

Use um clone completo do fork para que o Git encontre os commits das quatro branches. Você vai precisar de Git, Node.js, npm, Python 3 e Clang com suporte a UndefinedBehaviorSanitizer.

```sh
git clone -b test/pr-evidence https://github.com/davioliveeira/DaUmBlock.git
cd DaUmBlock
mkdir -p checks/build
npm install --prefix checks/build --no-save playwright
checks/build/node_modules/.bin/playwright install chromium
NODE_PATH="$PWD/checks/build/node_modules" sh checks/reproduzir.sh
```

Os arquivos de teste e as novas capturas ficam em `checks/build/`. Para conferir o visual no WebKit depois de rodar a sequência acima, execute os dois comandos a seguir.

```sh
checks/build/node_modules/.bin/playwright install webkit
NODE_PATH="$PWD/checks/build/node_modules" ENGINE=webkit node checks/visual.cjs
```

## O que verificar

- [Início e Aparelhos](inicio.cjs) compara a primeira leitura, a espera por consultas, o histórico após reiniciar, a pausa, a perda de comunicação e o retorno da placa.
- [IP fixo](ip.py) testa instalação e configurações, com DHCP, máscaras contínuas e descontínuas e endereços incompatíveis. No original, a simulação aceita endereços IPv4 bem formados para isolar os erros de combinação. O [teste dos formulários](ip_ui.cjs) verifica as mensagens de erro com HTTP 400.
- [Listas](listas.cjs) simula falhas de download, contagens antigas, o limite de armazenamento, gravações e a retomada do acompanhamento. O [teste em C++](listas_server.py) reproduz uma exclusão em outra aba e verifica se o servidor preserva a lista que mudou de posição.
- [Interface](visual.cjs) cobre 25 estados em oito larguras. Verifica as dicas do gráfico, a navegação por teclado, os temas e o acesso ao menu de pausa.
- As [capturas](img/) mostram os mesmos dados fictícios antes e depois de cada mudança visual. O estilo do painel é uma adaptação do trabalho de Matheus Mongarde no [ZapFlow OS](https://github.com/matheusmongarde/zapflow), sob licença MIT.

Os testes de tela executam o HTML embutido em `web_ui.h` e os de rede compilam trechos de `web_server.h` com as dependências simuladas. O comportamento do rádio, o uso de memória durante a navegação e a gravação física da flash dependem de um teste em bancada.
