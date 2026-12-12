import Papa from 'papaparse';

interface ParseRequest {
  id: number;
  text: string;
}

self.onmessage = (event: MessageEvent<ParseRequest>) => {
  const { id, text } = event.data;
  try {
    const results = Papa.parse(text, {
      header: true,
      skipEmptyLines: true,
      comments: '#',
    });
    self.postMessage({
      id,
      data: results.data,
      errors: results.errors,
      fields: results.meta.fields,
    });
  } catch (error) {
    self.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
