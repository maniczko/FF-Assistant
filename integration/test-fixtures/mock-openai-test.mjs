// Offline fixture for demo-openai integration tests. Never contacts the network.
globalThis.fetch = async (url, options) => {
  if (url !== 'https://api.openai.com/v1/responses') throw Error('unexpected destination');
  const body = JSON.parse(options.body);
  if (body.store !== false || body.max_output_tokens !== 240 || !body.input?.[1]?.content) throw Error('invalid test request');
  return {
    ok: true,
    async text() {
      return JSON.stringify({status:'completed',output:[{content:[{type:'output_text',text:'Testowa odpowiedź API.'}]}],usage:{input_tokens:20,output_tokens:6}});
    }
  };
};
