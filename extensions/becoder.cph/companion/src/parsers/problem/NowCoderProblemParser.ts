/*---------------------------------------------------------------------------------------------
 *  Derived from Competitive Companion. Copyright (c) 2017 Jasper van Merle.
 *  Licensed under the MIT License. See companion/LICENSE and UPSTREAM.md.
 *--------------------------------------------------------------------------------------------*/
import { Sendable } from '../../models/Sendable';
import { TaskBuilder } from '../../models/TaskBuilder';
import { htmlToElement } from '../../utils/dom';
import { Parser } from '../Parser';

export class NowCoderProblemParser extends Parser {
  public getMatchPatterns(): string[] {
    return [
      'https://ac.nowcoder.com/acm/problem/*',
      'https://ac.nowcoder.com/acm/contest/*/*',
      'https://ac.nowcoder.com/pat/*/problem/*',
    ];
  }

  public async parse(url: string, html: string): Promise<Sendable> {
    const elem = htmlToElement(html);
    const task = new TaskBuilder('NowCoder').setUrl(url);

    if (url.includes('/acm/')) {
      this.parseACM(elem, task);
      const match = /^\/acm\/contest\/([1-9]\d*)\/([A-Z][A-Z0-9]*)\/?$/i.exec(new URL(url).pathname);
      if (match) {
        const contestURL = 'https://ac.nowcoder.com/acm/contest/' + match[1];
        const hasHome = [...elem.querySelectorAll('a[title="返回比赛主页"][href]')].some(node => {
          try { return new URL(node.getAttribute('href'), url).href.replace(/\/$/, '') === contestURL; }
          catch { return false; }
        });
        const prefix = match[2].toUpperCase() + '-' + task.name + '_';
        const title = elem.querySelector('title')?.textContent ?? '';
        const name = title.startsWith(prefix) ? title.slice(prefix.length).trim() : '';
        if (hasHome && name && name.length <= 1000) { task.setCategory(name); }
      }
    } else {
      this.parsePAT(elem, task);
    }

    return task.build();
  }

  private parseACM(elem: Element, task: TaskBuilder): void {
    task.setName(elem.querySelector('.terminal-topic-title').textContent.trim());

    const timeLimitStr = elem.querySelector('.question-intr > .subject-item-wrap > span').textContent.split('，').pop();
    task.setTimeLimit(parseInt(/(\d+)/.exec(timeLimitStr)[1], 10) * 1000);

    const memoryLimitStr = elem
      .querySelector('.question-intr > .subject-item-wrap > span:nth-of-type(2)')
      .textContent.split('，')
      .pop();
    task.setMemoryLimit(parseInt(/(\d+)/.exec(memoryLimitStr)[1], 10));

    elem.querySelectorAll('.question-oi-bd').forEach(tests => {
      const blocks = tests.querySelectorAll('pre');
      task.addTest(blocks[0].textContent, blocks[1].textContent);
    });
  }

  private parsePAT(elem: Element, task: TaskBuilder): void {
    task.setName(elem.querySelector('.pat-content h3').textContent.trim().split(' (')[0]);

    const limitsStr = elem.querySelector('.pat-content .pat-detail-info').textContent;
    task.setTimeLimit(parseInt(/(\d+) ms/.exec(limitsStr)[1]));
    task.setMemoryLimit(parseInt(/(\d+) KB/.exec(limitsStr)[1], 10) / 1024);

    const blocks = [...elem.querySelectorAll('.module-body h3 > b')]
      .filter(el => el.textContent.includes('子:'))
      .map(el => el.parentElement.nextElementSibling);

    for (let i = 0; i < blocks.length - 1; i += 2) {
      task.addTest(blocks[i].innerHTML, blocks[i + 1].innerHTML);
    }
  }
}
