import fs from 'node:fs';
import path from 'node:path';

export function loadContentStylesheet(rootDir = process.cwd()) {
  const stylesDir = path.join(rootDir, 'src/content/renderers/styles');
  const orderPath = path.join(stylesDir, 'order.json');
  const orderedFiles = JSON.parse(fs.readFileSync(orderPath, 'utf8'));
  return orderedFiles
    .map((fileName) => fs.readFileSync(path.join(stylesDir, fileName), 'utf8'))
    .join('');
}
