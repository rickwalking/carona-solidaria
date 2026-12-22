import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  ConsentRow,
  ContinueBar,
  Counter,
  HalfFigure,
  LineAction,
  Message,
  Notice,
  ProgressLine,
  TextField,
  ValueField,
} from '@/ui';

import { OTHER, YOU } from './drawing-sections';
import { Section } from './section';

const nothing = () => undefined;

export function FormSections() {
  const { t } = useTranslation('gallery');
  const [people, setPeople] = useState(2);
  const [note, setNote] = useState(t('field.noteValue'));
  const [agreed, setAgreed] = useState(true);
  const [optional, setOptional] = useState(false);
  const place = t('field.place');
  const change = <LineAction label={t('actions.change')} onPress={nothing} />;
  return (
    <>
      <Section title={t('sections.counter')}>
        <Counter
          label={t('counter.label')}
          help={t('counter.help')}
          value={people}
          min={1}
          max={4}
          onChange={setPeople}
        />
        <Counter
          label={t('counter.label')}
          value={1}
          min={1}
          max={1}
          onChange={nothing}
          error={t('error')}
        />
      </Section>
      <Section title={t('sections.field')}>
        <ValueField
          label={place}
          value={t('field.saved')}
          leading={<HalfFigure tile={YOU} side="left" radius={16} />}
          trailing={change}
        />
        <ValueField
          label={place}
          value={t('field.none')}
          error={t('field.missing')}
          onPress={nothing}
        />
        <ValueField label={place} value={t('field.saved')} disabled />
        <ValueField label={place} value={t('field.saved')} loading />
        <ValueField
          label={t('field.time')}
          value={t('field.timeValue')}
          prominent
          onPress={nothing}
        />
        <TextField
          label={t('field.note')}
          help={t('field.help')}
          value={note}
          onChangeText={setNote}
          multiline
        />
        <TextField label={t('field.note')} value={note} onChangeText={nothing} error={t('error')} />
        <TextField label={t('field.note')} value={note} onChangeText={nothing} disabled />
        <TextField label={t('field.note')} value={note} onChangeText={nothing} loading />
      </Section>
      <Section title={t('sections.notice')}>
        <Notice you={YOU} other={{ tile: OTHER, name: t('names.paulo') }}>
          {t('notice')}
        </Notice>
        <Notice you={YOU}>{t('notice')}</Notice>
      </Section>
      <Section title={t('sections.message')}>
        <Message>{t('message.info')}</Message>
        {/* It stays here because its owner does not remove it. */}
        <Message kind="success" onDismiss={nothing}>
          {t('message.success')}
        </Message>
        <Message kind="error" onRetry={nothing}>
          {t('message.error')}
        </Message>
      </Section>
      <Section title={t('sections.consent')}>
        <ConsentRow
          title={t('consent.required')}
          summary={t('consent.requiredText')}
          checked={agreed}
          onChange={setAgreed}
          onReadAll={nothing}
        />
        <ConsentRow
          title={t('consent.optional')}
          summary={t('consent.optionalText')}
          checked={optional}
          onChange={setOptional}
          optional
        />
      </Section>
      <Section title={t('sections.progress')}>
        <ProgressLine
          steps={[
            { label: t('progress.asked'), detail: t('field.timeValue') },
            { label: t('progress.accepted') },
            { label: t('progress.done') },
          ]}
          current={1}
        />
      </Section>
      <Section title={t('sections.bar')}>
        <ContinueBar label={t('continue')} visible onPress={nothing} />
      </Section>
    </>
  );
}
