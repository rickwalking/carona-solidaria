import { act, fireEvent, screen, userEvent } from '@testing-library/react-native';
import { useState } from 'react';
import { AccessibilityInfo, Animated } from 'react-native';

import { GalleryScreen } from '@/features/gallery';
import {
  Car,
  ContinueBar,
  Counter,
  Crossroads,
  DevotionalText,
  EventRow,
  Filter,
  Header,
  HalfFigure,
  LineAction,
  Loading,
  MapRegion,
  Message,
  Pair,
  RideRow,
  RouteOptions,
  Signpost,
  TabBar,
  TextField,
  ValueField,
  ConsentRow,
  type Direction,
  type PairSituation,
} from '@/ui';

import { layOut, loadUiFirst, nodesOf, renderUi, wrapUi } from '../support/ui';

loadUiFirst(() => renderUi(<GalleryScreen />));

const nothing = () => undefined;
const user = userEvent.setup();
let announce: jest.SpyInstance;
let settings: { motion: boolean; reader: boolean };

beforeEach(() => {
  settings = { motion: false, reader: false };
  announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(nothing);
  jest
    .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
    .mockImplementation(async () => settings.motion);
  jest
    .spyOn(AccessibilityInfo, 'isScreenReaderEnabled')
    .mockImplementation(async () => settings.reader);
});
afterEach(() => jest.restoreAllMocks());

const paths = (view: Awaited<ReturnType<typeof renderUi>>) =>
  nodesOf(view.toJSON()).filter(({ type }) => type === 'RNSVGPath');

describe('signpost', () => {
  it('ignores taps while sending, and says so', async () => {
    const onPress = jest.fn();
    await renderUi(<Signpost label="Pedir lugar" busy onPress={onPress} />);
    const button = screen.getByRole('button', { name: 'Enviando' });
    expect(button).toBeBusy();
    await user.press(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('says in words why it is not available', async () => {
    const onPress = jest.fn();
    await renderUi(
      <Signpost label="Enviar" disabled reason="Falta o trajeto." onPress={onPress} />,
    );
    const button = screen.getByRole('button', { name: 'Enviar' });
    expect(button).toBeDisabled();
    expect(button).toHaveProp('accessibilityHint', 'Falta o trajeto.');
    await user.press(button);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('stays active after an error', async () => {
    const onPress = jest.fn();
    await renderUi(<Signpost label="Enviar" error="Algo deu errado." onPress={onPress} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Algo deu errado.');
    await user.press(screen.getByRole('button', { name: 'Enviar' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('reads an error out on both systems', async () => {
    await renderUi(<Signpost label="Enviar" onPress={nothing} />);
    expect(announce).not.toHaveBeenCalled();
    await screen.rerender(wrapUi(<Signpost label="Enviar" error="Não deu." onPress={nothing} />));
    await screen.rerender(wrapUi(<Signpost label="Enviar" error="Não deu." onPress={nothing} />));
    expect(announce.mock.calls).toEqual([['Não deu.']]);
  });

  it('draws the carved line while pressed and the focus line while focused', async () => {
    const view = await renderUi(<Signpost label="Ligar" onPress={nothing} />);
    await layOut(view);
    const rest = paths(view).length;
    const button = screen.getByRole('button');
    await fireEvent(button, 'pressIn');
    expect(paths(view)).toHaveLength(rest + 1);
    await fireEvent(button, 'pressOut');
    await fireEvent(button, 'focus');
    expect(screen.getByTestId('focus-line', { includeHiddenElements: true })).toBeTruthy();
    await fireEvent(button, 'blur');
    expect(paths(view)).toHaveLength(rest);
  });
});

it('keeps the two arms of the crossroads equal, and stacks them for large text', async () => {
  const sign = (
    <Crossroads
      left={{ label: 'Preciso de carona', onPress: nothing }}
      right={{ label: 'Ofereço carona', onPress: nothing }}
    />
  );
  const row = () => screen.getAllByRole('button')[0]?.parent;
  await renderUi(sign);
  expect(row()).toHaveStyle({ flexDirection: 'row' });
  await screen.unmount();
  await renderUi(sign, { fontScale: 2 });
  expect(row()).not.toHaveStyle({ flexDirection: 'row' });
  expect(screen.getAllByRole('button').map(({ props }) => props.accessibilityLabel)).toEqual([
    'Preciso de carona',
    'Ofereço carona',
  ]);
});

it('runs a line action once, and not while it is sending', async () => {
  const onPress = jest.fn();
  await renderUi(<LineAction label="Cancelar reserva" quiet error="Não deu." onPress={onPress} />);
  await user.press(screen.getByRole('button', { name: 'Cancelar reserva' }));
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('alert')).toHaveTextContent('Não deu.');
  await screen.rerender(wrapUi(<LineAction label="Cancelar reserva" busy onPress={onPress} />));
  await user.press(screen.getByRole('button', { name: 'Enviando' }));
  expect(onPress).toHaveBeenCalledTimes(1);
});

describe('choices', () => {
  function Choice() {
    const [value, setValue] = useState<'all' | Direction>('all');
    return (
      <Filter
        label="Mostrar"
        options={[
          { value: 'all', label: 'Todas' },
          { value: 'to_event', label: 'Ida', direction: 'to_event' },
        ]}
        value={value}
        onChange={setValue}
      />
    );
  }

  it('is a group of radio options with their position', async () => {
    await renderUi(<Choice />);
    expect(screen.getByRole('radio', { name: 'Todas, 1 de 2' })).toBeChecked();
    await user.press(screen.getByRole('radio', { name: 'Ida, 2 de 2' }));
    expect(screen.getByRole('radio', { name: 'Ida, 2 de 2' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Todas, 1 de 2' })).not.toBeChecked();
  });

  it('explains a direction that cannot be chosen', async () => {
    const onChange = jest.fn();
    await renderUi(
      <RouteOptions
        label="Trajeto"
        value="to_event"
        onChange={onChange}
        unavailable={{ from_event: 'Marcos só oferece ida' }}
        error="Escolha o trajeto."
      />,
    );
    const off = screen.getByRole('radio', { name: 'Volta, Marcos só oferece ida, 2 de 3' });
    expect(off).toBeDisabled();
    await user.press(off);
    expect(onChange).not.toHaveBeenCalled();
    await user.press(screen.getByRole('radio', { name: 'Ida e volta, os dois trajetos, 3 de 3' }));
    expect(onChange).toHaveBeenCalledWith('round_trip');
    expect(screen.getByRole('alert')).toHaveTextContent('Escolha o trajeto.');
  });
});

describe('counter', () => {
  function People() {
    const [value, setValue] = useState(1);
    return (
      <Counter
        label="Adultos"
        value={value}
        min={1}
        max={3}
        onChange={setValue}
        announce={(count) => `${count} lugares`}
      />
    );
  }
  const counter = () => screen.getByLabelText('Adultos');
  const step = (actionName: string) =>
    fireEvent(counter(), 'accessibilityAction', { nativeEvent: { actionName } });

  it('is one adjustable element that stops at its limits', async () => {
    await renderUi(<People />);
    expect(counter()).toHaveProp('accessibilityRole', 'adjustable');
    expect(counter()).toHaveAccessibilityValue({ text: '1. Mínimo.' });
    await step('decrement');
    expect(announce).not.toHaveBeenCalled();
    await step('increment');
    expect(counter()).toHaveAccessibilityValue({ text: '2' });
    expect(announce).toHaveBeenCalledWith('2 lugares');
    await step('increment');
    await step('increment');
    expect(counter()).toHaveAccessibilityValue({ text: '3. Máximo.' });
  });

  it('has two keys for the hand', async () => {
    await renderUi(<People />);
    const key = (name: string) => screen.getByLabelText(name, { includeHiddenElements: true });
    expect(key('Diminuir')).toBeDisabled();
    await user.press(key('Aumentar'));
    expect(counter()).toHaveAccessibilityValue({ text: '2' });
    expect(key('Diminuir')).toBeEnabled();
  });
});

describe('fields', () => {
  it('names the input and reads out the error and the help', async () => {
    const onChangeText = jest.fn();
    const onBlur = jest.fn();
    await renderUi(
      <TextField
        label="Observações"
        help="Só o motorista vê."
        error="Texto longo demais."
        value=""
        onChangeText={onChangeText}
        onBlur={onBlur}
      />,
    );
    const input = screen.getByLabelText('Observações');
    expect(input).toHaveProp('accessibilityHint', 'Texto longo demais. Só o motorista vê.');
    await user.type(input, 'oi');
    expect(onChangeText).toHaveBeenLastCalledWith(expect.stringContaining('i'));
    expect(onBlur).toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Texto longo demais.');
  });

  it('breaks the line in two on an error, thickens it on focus, and drops it when disabled', async () => {
    const field = (props: object) => (
      <TextField label="Nome" value="" onChangeText={nothing} {...props} />
    );
    const heights = async (props: object, focus = false) => {
      const view = await renderUi(field(props));
      if (focus) await fireEvent(screen.getByLabelText('Nome'), 'focus');
      await layOut(view);
      const lines = nodesOf(view.toJSON()).filter(({ type }) => type === 'RNSVGSvgView');
      const result = lines.map(({ props: { bbHeight } }) => Number(bbHeight));
      await screen.unmount();
      return result;
    };
    expect(await heights({})).toEqual([5]);
    expect(await heights({ error: 'Falta.' })).toEqual([5, 5]);
    expect(await heights({}, true)).toEqual([7]);
    expect(await heights({ disabled: true })).toEqual([]);
  });

  it('opens a place or time, unless it is loading', async () => {
    const onPress = jest.fn();
    await renderUi(<ValueField label="Horário" value="8h15" onPress={onPress} />);
    await user.press(screen.getByRole('button', { name: 'Horário, 8h15' }));
    expect(onPress).toHaveBeenCalledTimes(1);
    await screen.rerender(
      wrapUi(<ValueField label="Horário" value="8h15" loading onPress={onPress} />),
    );
    expect(screen.getByLabelText('Horário, Carregando')).toBeDisabled();
    // Only a value: not a control, so also not one that is unavailable.
    await screen.rerender(wrapUi(<ValueField label="Horário" value="8h15" />));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByLabelText('Horário, 8h15')).toBeEnabled();
  });
});

describe('rows', () => {
  const departure = new Date('2027-01-10T08:15:00-03:00');

  it('says a ride in one sentence', async () => {
    const onPress = jest.fn();
    const block = jest.fn();
    await renderUi(
      <RideRow
        name="Marcos"
        direction="round_trip"
        departure={departure}
        freeSeats={4}
        distanceKm={2.2}
        onPress={onPress}
        actions={[{ name: 'block', label: 'Bloquear', onPress: block }]}
      />,
    );
    const row = screen.getByRole('button', {
      name: 'Marcos, ida e volta, sai às 8 e 15, a cerca de 2 quilômetros de você, 4 lugares livres.',
    });
    expect(screen.getByText('Sai às 8h15 · 4 lugares')).toBeOnTheScreen();
    expect(screen.getByText('Ida e volta · a ~2 km de você')).toBeOnTheScreen();
    await user.press(row);
    expect(onPress).toHaveBeenCalledTimes(1);
    await fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'block' } });
    expect(block).toHaveBeenCalledTimes(1);
  });

  it('does not open a full car, and keeps its other actions', async () => {
    const block = jest.fn();
    const onPress = jest.fn();
    await renderUi(
      <RideRow
        name="Paulo"
        direction="from_event"
        departure="after_event"
        freeSeats={0}
        offeredSeats={3}
        onPress={onPress}
        actions={[{ name: 'block', label: 'Bloquear', onPress: block }]}
      />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    const row = screen.getByLabelText('Paulo, volta, sai após o encontro, sem lugares.');
    expect(row).toBeEnabled();
    await fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'block' } });
    expect(block).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Após o encontro · Sem lugares')).toBeOnTheScreen();
  });

  it('says an event in one sentence, with my part in it', async () => {
    await renderUi(
      <EventRow
        title="Reunião de oração"
        startsAt={new Date('2027-01-06T19:30:00-03:00')}
        venue="Igreja Exemplo"
        figure="oracao"
        involvement="rider"
        onPress={nothing}
      />,
    );
    expect(
      screen.getByRole('button', {
        name: 'Reunião de oração, quarta-feira, 6 de janeiro, 19 e 30, Igreja Exemplo. Você vai de carona.',
      }),
    ).toBeOnTheScreen();
    expect(screen.getByText('qua. · 19h30 · Igreja Exemplo')).toBeOnTheScreen();
  });

  it.each([
    [0.3, 'Ida · a menos de 1 km de você'],
    [0.6, 'Ida · a ~1 km de você'],
  ])('writes %f km as "%s"', async (distanceKm, text) => {
    await renderUi(
      <RideRow
        name="Marcos"
        direction="to_event"
        departure={departure}
        freeSeats={1}
        distanceKm={distanceKm}
      />,
    );
    expect(screen.getByText(text)).toBeOnTheScreen();
  });

  it('stacks the facts for large text', async () => {
    await renderUi(
      <RideRow name="Marcos" direction="to_event" departure={departure} freeSeats={1} />,
      { fontScale: 2 },
    );
    expect(screen.getByText('Sai às 8h15')).toBeOnTheScreen();
    expect(screen.getByText('1 lugar')).toBeOnTheScreen();
  });
});

describe('the car', () => {
  it.each([
    [
      { driver: 'Marcos', offered: 4, taken: 1, yours: 1 },
      'Carro de Marcos, ida e volta. Seu lugar é na frente. 3 lugares livres.',
    ],
    [{ driver: null, offered: 4, taken: 1 }, 'Seu carro, ida e volta. 1 de 4 lugares ocupados.'],
    [{ driver: null, offered: 1 }, 'Seu carro, ida e volta. 1 lugar livre.'],
    [{ driver: 'Ana', offered: 2, taken: 2 }, 'Carro de Ana, ida e volta. Nenhum lugar livre.'],
    [{ driver: 'Ana', offered: 6, taken: 2 }, 'Carro de Ana, ida e volta. 4 lugares livres.'],
  ])('%j is "%s"', async (car, spoken) => {
    await renderUi(<Car direction="round_trip" length={144} {...car} />);
    expect(screen.getByRole('image', { name: spoken })).toBeOnTheScreen();
  });
});

it('fades a person into the seat, and only when the seats change', async () => {
  const timing = jest.spyOn(Animated, 'timing');
  const car = (taken: number, direction: Direction = 'to_event') =>
    wrapUi(<Car direction={direction} offered={4} taken={taken} driver="Marcos" length={144} />);
  await renderUi(car(1));
  await screen.rerender(car(1));
  await screen.rerender(car(1, 'from_event'));
  expect(timing).not.toHaveBeenCalled();
  await screen.rerender(car(2, 'from_event'));
  expect(timing).toHaveBeenCalledTimes(1);
  expect(timing.mock.calls[0]?.[1]).toMatchObject({ duration: 100, toValue: 1 });
});

describe('the pair', () => {
  const pair = (situation: PairSituation) => (
    <Pair situation={situation} you={66} other={79} name="Marcos" radius={44} />
  );

  it.each([
    ['asked', 'Sua metade espera a outra. Aguardando motorista.'],
    ['invited', 'A metade de Marcos espera a sua. Convite de Marcos.'],
    ['about_to_confirm', 'Sua metade e a metade de Marcos, ainda separadas.'],
    ['confirmed', 'Sua metade e a metade de Marcos formam uma figura. Carona confirmada.'],
    ['finished', 'Carona concluída.'],
    ['cancelled', 'Sua metade e a metade de Marcos, separadas. Carona cancelada.'],
  ] as const)('%s is "%s"', async (situation, spoken) => {
    await renderUi(pair(situation));
    expect(screen.getByRole('image', { name: spoken })).toBeOnTheScreen();
  });

  it.each([
    [false, 280, 4, 0],
    [true, 100, 0, 1],
  ])('joins once (reduced motion: %s)', async (reduced, duration, from, to) => {
    settings.motion = reduced;
    const timing = jest.spyOn(Animated, 'timing');
    const setValue = jest.spyOn(Animated.Value.prototype, 'setValue');
    await renderUi(pair('about_to_confirm'));
    expect(timing).not.toHaveBeenCalled();
    await screen.rerender(wrapUi(pair('confirmed')));
    expect(timing).toHaveBeenCalledTimes(1);
    expect(timing.mock.calls[0]?.[1]).toMatchObject({ duration, toValue: to });
    expect(setValue).toHaveBeenCalledWith(from);
    expect(announce.mock.calls).toEqual([['Confirmada']]);
    await screen.rerender(wrapUi(pair('confirmed')));
    expect(timing).toHaveBeenCalledTimes(1);
  });

  it('does not move or speak when it is already confirmed', async () => {
    const timing = jest.spyOn(Animated, 'timing');
    await renderUi(pair('confirmed'));
    expect(timing).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  });

  it('is silent next to a name, and an outline without a number', async () => {
    const view = await renderUi(<HalfFigure tile={null} side="right" radius={44} />);
    expect(screen.queryByRole('image')).toBeNull();
    expect(paths(view)).toHaveLength(1);
  });
});

describe('messages', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('is announced, and a success goes away after six seconds', async () => {
    const onDismiss = jest.fn();
    await renderUi(
      <Message kind="success" onDismiss={onDismiss}>
        Pedido enviado.
      </Message>,
    );
    expect(announce).toHaveBeenCalledWith('Pedido enviado.');
    await act(async () => jest.advanceTimersByTime(5_900));
    expect(screen.getByRole('alert')).toBeOnTheScreen();
    await act(async () => jest.advanceTimersByTime(200));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('counts the six seconds once, also when its owner draws it again', async () => {
    const onDismiss = jest.fn();
    const message = () => (
      <Message kind="success" onDismiss={() => onDismiss()}>
        Pedido enviado.
      </Message>
    );
    await renderUi(message());
    await act(async () => jest.advanceTimersByTime(4_000));
    await screen.rerender(wrapUi(message()));
    await act(async () => jest.advanceTimersByTime(2_100));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('goes away by itself when nobody removes it', async () => {
    await renderUi(<Message kind="success">Pedido enviado.</Message>);
    await act(async () => jest.advanceTimersByTime(6_100));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps an error, with a way to try again', async () => {
    await renderUi(
      <Message kind="error" onRetry={nothing}>
        Não deu.
      </Message>,
    );
    await act(async () => jest.advanceTimersByTime(60_000));
    expect(screen.getByRole('alert')).toHaveTextContent('Não deu.');
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeOnTheScreen();
  });

  it('says that it is loading only when it takes long', async () => {
    await renderUi(<Loading what="rides" />);
    expect(screen.queryByText('Carregando caronas')).toBeNull();
    await act(async () => jest.advanceTimersByTime(301));
    expect(screen.getByText('Carregando caronas')).toBeOnTheScreen();
    expect(announce).toHaveBeenCalledWith('Carregando caronas');
  });
});

it('hides the continue bar once its part is visible, and with a screen reader', async () => {
  const bar = (visible: boolean) => (
    <ContinueBar label="Continue: seu carro" visible={visible} onPress={nothing} />
  );
  await renderUi(bar(true));
  expect(screen.getByRole('button', { name: 'Continue: seu carro' })).toBeOnTheScreen();
  await screen.rerender(wrapUi(bar(false)));
  expect(screen.queryByRole('button')).toBeNull();
  await screen.unmount();
  settings.reader = true;
  await renderUi(bar(true));
  expect(screen.queryByRole('button')).toBeNull();
});

it('agrees with the whole row, and reads the full text elsewhere', async () => {
  const onChange = jest.fn();
  const onReadAll = jest.fn();
  await renderUi(
    <ConsentRow
      title="Ajudar"
      summary="Sem nome."
      optional
      checked={false}
      onChange={onChange}
      onReadAll={onReadAll}
    />,
  );
  const row = screen.getByRole('checkbox', { name: 'Ajudar. Opcional. Sem nome.' });
  expect(row).not.toBeChecked();
  await user.press(row);
  expect(onChange).toHaveBeenCalledWith(true);
  await user.press(screen.getByRole('link', { name: 'Ler completo: Ajudar' }));
  expect(onReadAll).toHaveBeenCalledTimes(1);
});

it('shows regions on the map, never a point', async () => {
  const onPress = jest.fn();
  const view = await renderUi(
    <>
      <MapRegion name={null} size={10} />
      <MapRegion name="Marcos" distanceKm={2} selected onPress={onPress} />
    </>,
  );
  expect(screen.getByLabelText('Sua região')).toBeTruthy();
  const region = screen.getByRole('button', {
    name: 'Marcos, região a cerca de 2 quilômetros de você',
  });
  expect(region).toBeSelected();
  await user.press(region);
  expect(onPress).toHaveBeenCalledTimes(1);
  const circles = nodesOf(view.toJSON()).filter(({ type }) => type === 'RNSVGCircle');
  expect(circles).toHaveLength(2);
  for (const { props } of circles) expect(Number(props.r)).toBeGreaterThanOrEqual(23);
  // Focus has a line of its own: a thicker ring means selected.
  await fireEvent(region, 'focus');
  expect(screen.getByTestId('focus-line', { includeHiddenElements: true })).toBeTruthy();
  await fireEvent(region, 'blur');
  await fireEvent(region, 'pressIn');
  expect(nodesOf(view.toJSON()).filter(({ type }) => type === 'RNSVGCircle')).toHaveLength(3);
});

it('says what a badge of the tab bar means, and which tab is open', async () => {
  const onSelect = jest.fn();
  await renderUi(
    <TabBar
      items={[
        { key: 'a', label: 'Eventos', figure: 'events' },
        {
          key: 'b',
          label: 'Minhas caronas',
          figure: 'rides',
          badge: 2,
          badgeLabel: '2 para responder',
        },
        { key: 'c', label: 'Avisos', figure: 'inbox', badge: 12, badgeLabel: '12 novos' },
        { key: 'd', label: 'Perfil', figure: 'profile' },
      ]}
      selected="b"
      onSelect={onSelect}
      you={66}
    />,
  );
  expect(screen.getByRole('tab', { name: 'Minhas caronas, 2 para responder' })).toBeSelected();
  expect(screen.getByText('9+')).toBeTruthy();
  await user.press(screen.getByRole('tab', { name: 'Avisos, 12 novos' }));
  expect(onSelect).toHaveBeenCalledWith('c');
});

it.each([
  [1, 120],
  [1.6, 72],
  [2, null],
])('at text size %f draws the header figure at %s dp', async (fontScale, expected) => {
  const figure = jest.fn(() => null);
  const onBack = jest.fn();
  await renderUi(<Header title="Culto" onBack={onBack} onMore={nothing} figure={figure} />, {
    fontScale,
  });
  if (expected === null) expect(figure).not.toHaveBeenCalled();
  else expect(figure).toHaveBeenLastCalledWith(expected);
  await user.press(screen.getByRole('button', { name: 'Voltar' }));
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Mais opções' })).toBeOnTheScreen();
});

it('reads a devotional text as one element', async () => {
  const view = await renderUi(<DevotionalText text="Texto" reference="Referência" />);
  expect(nodesOf(view.toJSON()).filter(({ props }) => props.accessible === true)).toHaveLength(1);
});
