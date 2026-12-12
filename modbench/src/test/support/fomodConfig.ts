const option = (name: string, plugin: string): string =>
  `<plugin name="${name}"><description/><files><file source="${plugin}" destination="${plugin.split('/').pop() ?? ''}"/></files>`
  + '<typeDescriptor><type name="Optional"/></typeDescriptor></plugin>';

/** A FOMOD's module config: its step Main's group Pick takes exactly one of A and B, which land a/A.esp and b/B.esp at
 *  the root, and every choice lands `required`, its files' XML. */
export const pickAOrB = (required = ''): string =>
  `<config><moduleName>Pick</moduleName><requiredInstallFiles>${required}</requiredInstallFiles>`
  + '<installSteps order="Explicit"><installStep name="Main"><optionalFileGroups order="Explicit">'
  + `<group name="Pick" type="SelectExactlyOne"><plugins order="Explicit">${option('A', 'a/A.esp')}${option('B', 'b/B.esp')}</plugins></group>`
  + '</optionalFileGroups></installStep></installSteps></config>';
