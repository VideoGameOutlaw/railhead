/** Draws the README pictures from the same scenes as the page. */
import { writeFileSync } from 'node:fs';
import { GraphModel, PanelModel } from '../web/state.js';
import { panelScene } from '../web/scene.js';
import { trainGraph } from '../web/charts.js';

const plate = (svg: string): string => svg.replace(/(<svg[^>]*>)/, '$1<style>text{font-family:Palatino,Georgia,serif}</style><rect width="100%" height="100%" fill="#f8f1df"/>');
const m = new PanelModel('line');
for (let k = 0; k < 400 && (k < 30 || m.sim.trains.filter((t) => t.state === 'running').length < 3); k++) m.advance(10);
writeFileSync('docs/panel.svg', plate(panelScene(m.w.net, m.w.schematic, m.view(), 1000, false).svg));
writeFileSync('docs/graph.svg', plate(trainGraph(new GraphModel().data(), 1000)));
