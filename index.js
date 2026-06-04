const { Client, GatewayIntentBits, EmbedBuilder } = require('discord.js');
const fs   = require('fs');
const path = require('path');
const { checkAnswer } = require('./answerChecker');

// ── Config ────────────────────────────────────────────────────────────────────
const TOKEN                = process.env.DISCORD_TOKEN;
const QUIZ_CHANNEL_ID      = process.env.QUIZ_CHANNEL_ID;
const ADMIN_USER_ID        = process.env.ADMIN_USER_ID;
const QUESTION_TIMEOUT_SEC = parseInt(process.env.QUESTION_TIMEOUT_SEC || '60');
const SPEED_BONUS_SEC      = parseInt(process.env.SPEED_BONUS_SEC      || '15');

// ── Questions ─────────────────────────────────────────────────────────────────
const ALL_QUESTIONS = require('./questions.json');

// ── Persistance JSON ──────────────────────────────────────────────────────────
const DATA_FILE = path.join(__dirname, 'quiz_data.json');

function loadData() {
  if (!fs.existsSync(DATA_FILE)) return { scores: {}, usedQuestions: [] };
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { return { scores: {}, usedQuestions: [] }; }
}

function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

// ── State ─────────────────────────────────────────────────────────────────────
let activeQuestion = null;

// ── Helpers ───────────────────────────────────────────────────────────────────
function pickRandomQuestion() {
  const data = loadData();
  const available = ALL_QUESTIONS.filter(q => !data.usedQuestions.includes(q.n));
  let q;
  if (available.length === 0) {
    data.usedQuestions = [];
    q = ALL_QUESTIONS[Math.floor(Math.random() * ALL_QUESTIONS.length)];
  } else {
    q = available[Math.floor(Math.random() * available.length)];
  }
  data.usedQuestions.push(q.n);
  saveData(data);
  return q;
}

function recordAnswer(userId, username, pts, isCorrect) {
  const data = loadData();
  if (!data.scores[userId]) {
    data.scores[userId] = { username, points: 0, correct: 0, answered: 0 };
  }
  data.scores[userId].username  = username;
  data.scores[userId].points   += pts;
  data.scores[userId].answered += 1;
  if (isCorrect) data.scores[userId].correct += 1;
  saveData(data);
}

const DIFF_EMOJI = { facile: '🟢', moyen: '🟡', difficile: '🟠', expert: '🔴' };
const CAT_EMOJI  = {
  nutrition: '🥩', hydratation: '💧', entrainement: '🏋️',
  recuperation: '😴', hormones: '⚗️', sommeil: '🌙', stress: '🔥'
};

function buildQuestionEmbed(q, usedCount) {
  const diff  = DIFF_EMOJI[q.diff] || '';
  const cat   = CAT_EMOJI[q.cat]  || '';
  const total = ALL_QUESTIONS.length;
  return new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle(`❓ Question #${q.n}`)
    .setDescription(`**${q.q}**`)
    .addFields(
      { name: 'Catégorie',  value: `${cat} ${q.cat.charAt(0).toUpperCase()+q.cat.slice(1)}`, inline: true },
      { name: 'Difficulté', value: `${diff} ${q.diff}`,                                      inline: true },
      { name: '⏱️ Temps',  value: `${QUESTION_TIMEOUT_SEC}s`,                                inline: true }
    )
    .setFooter({ text: `${usedCount}/${total} questions posées · Réponds dans ce salon ! ⚡ Bonus vitesse = 2 pts dans les ${SPEED_BONUS_SEC}s` });
}

async function closeQuestion(reason = 'timeout') {
  if (!activeQuestion) return;
  const { question } = activeQuestion;
  clearTimeout(activeQuestion.timer);
  activeQuestion = null;

  const channel = await client.channels.fetch(QUIZ_CHANNEL_ID).catch(() => null);
  if (channel) {
    const embed = new EmbedBuilder()
      .setColor(reason === 'timeout' ? 0xED4245 : 0x57F287)
      .setTitle(`⏹️ Question #${question.n} — Terminée`)
      .setDescription(`**Réponse officielle :**\n${question.a}`)
      .setFooter({ text: 'Tape !réponse pour voir le classement.' });
    await channel.send({ embeds: [embed] }).catch(console.error);
  }
}

// ── Envoi DM (avec fallback si DMs bloqués) ───────────────────────────────────
async function sendDM(user, content) {
  try {
    await user.send(content);
  } catch {
    // DMs bloqués par l'utilisateur → on ignore silencieusement
    console.log(`[DM] Impossible d'envoyer un DM à ${user.username} (DMs bloqués)`);
  }
}

// ── Client ────────────────────────────────────────────────────────────────────
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: ['MESSAGE', 'CHANNEL'],
});

client.on('ready', () => {
  console.log(`✅ Connecté : ${client.user.tag}`);
  console.log(`   Salon quiz : ${QUIZ_CHANNEL_ID}`);
  console.log(`   Admin      : ${ADMIN_USER_ID}`);
});

client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  if (message.channel.id !== QUIZ_CHANNEL_ID) return;

  const cmd = message.content.trim().toLowerCase();

  // ── !question ───────────────────────────────────────────────────────────────
  if (cmd === '!question') {
    if (message.author.id !== ADMIN_USER_ID) {
      const m = await message.reply('❌ Seul l\'hôte peut lancer une question !');
      setTimeout(() => m.delete().catch(() => {}), 5000);
      return;
    }
    if (activeQuestion) {
      const m = await message.reply('⚠️ Une question est déjà en cours !');
      setTimeout(() => m.delete().catch(() => {}), 5000);
      return;
    }

    await message.delete().catch(() => {});

    const q    = pickRandomQuestion();
    const used = loadData().usedQuestions.length;

    activeQuestion = {
      question:     q,
      startedAt:    Date.now(),
      answered:     new Set(),
      firstCorrect: null,
      timer:        null,
    };

    await message.channel.send({
      content: `📢 **Nouvelle question !** — Réponds directement dans ce salon ! Tes réponses seront supprimées pour éviter la copie. ⚡ Bonus vitesse dans les **${SPEED_BONUS_SEC}s** !`,
      embeds:  [buildQuestionEmbed(q, used)],
    });

    activeQuestion.timer = setTimeout(() => closeQuestion('timeout'), QUESTION_TIMEOUT_SEC * 1000);
    return;
  }

  // ── !réponse / !reponse / !leaderboard ─────────────────────────────────────
  if (['!réponse', '!reponse', '!leaderboard'].includes(cmd)) {
    await message.delete().catch(() => {});

    const data   = loadData();
    const sorted = Object.entries(data.scores)
      .map(([id, s]) => ({ id, ...s }))
      .sort((a, b) => b.points - a.points || b.correct - a.correct)
      .slice(0, 20);

    if (!sorted.length) {
      const m = await message.channel.send('Aucune réponse enregistrée pour l\'instant.');
      setTimeout(() => m.delete().catch(() => {}), 5000);
      return;
    }

    const medals = ['🥇', '🥈', '🥉'];
    const lines  = sorted.map((r, i) => {
      const medal = medals[i] || `**#${i + 1}**`;
      return `${medal} **${r.username}** — ${r.points} pts  *(${r.correct}/${r.answered} correctes)*`;
    });

    const embed = new EmbedBuilder()
      .setColor(0xFFD700)
      .setTitle('👑 Classement IQLET')
      .setDescription(lines.join('\n'))
      .setFooter({ text: '1 pt bonne réponse · 2 pts si le plus rapide (dans les ' + SPEED_BONUS_SEC + 's)' });

    await message.channel.send({ embeds: [embed] });
    return;
  }

  // ── !stop ───────────────────────────────────────────────────────────────────
  if (cmd === '!stop') {
    if (message.author.id !== ADMIN_USER_ID) return;
    await message.delete().catch(() => {});
    if (!activeQuestion) return;
    await closeQuestion('manual');
    return;
  }

  // ── !reset ──────────────────────────────────────────────────────────────────
  if (cmd === '!reset') {
    if (message.author.id !== ADMIN_USER_ID) return;
    await message.delete().catch(() => {});
    if (activeQuestion) { clearTimeout(activeQuestion.timer); activeQuestion = null; }
    saveData({ scores: {}, usedQuestions: [] });
    const m = await message.channel.send('✅ Scores et questions remis à zéro.');
    setTimeout(() => m.delete().catch(() => {}), 5000);
    return;
  }

  // ── !resetquestions ─────────────────────────────────────────────────────────
  if (cmd === '!resetquestions') {
    if (message.author.id !== ADMIN_USER_ID) return;
    await message.delete().catch(() => {});
    const data = loadData();
    data.usedQuestions = [];
    saveData(data);
    const m = await message.channel.send('✅ Pool de questions remis à zéro (scores conservés).');
    setTimeout(() => m.delete().catch(() => {}), 5000);
    return;
  }

  // ── Réponse à une question en cours ────────────────────────────────────────
  if (activeQuestion) {
    // Supprimer immédiatement le message pour éviter la copie
    await message.delete().catch(() => {});

    const userId   = message.author.id;
    const username = message.author.username;

    if (activeQuestion.answered.has(userId)) {
      await sendDM(message.author, '⚠️ Tu as déjà répondu à cette question !');
      return;
    }

    activeQuestion.answered.add(userId);

    const correct = checkAnswer(message.content.trim(), activeQuestion.question.a);
    const elapsed = (Date.now() - activeQuestion.startedAt) / 1000;
    const isFirst = correct && activeQuestion.firstCorrect === null && elapsed <= SPEED_BONUS_SEC;

    const data   = loadData();
    const before = data.scores[userId]?.points ?? 0;

    if (correct) {
      const pts = isFirst ? 2 : 1;
      if (activeQuestion.firstCorrect === null) activeQuestion.firstCorrect = userId;
      recordAnswer(userId, username, pts, true);
      const after = (data.scores[userId]?.points ?? 0) + pts;

      // DM de confirmation
      await sendDM(message.author,
        isFirst
          ? `⚡ **Bonne réponse ET le plus rapide !**\n+2 pts 🎉 *(en ${elapsed.toFixed(1)}s)*\n📊 Total : **${after} pts**`
          : `✅ **Bonne réponse !**\n+1 pt\n📊 Total : **${before + 1} pts**`
      );

      // Annonce dans le salon
      await message.channel.send(
        isFirst
          ? `⚡ **${username}** a été le plus rapide ! *(${elapsed.toFixed(1)}s)* — **+2 pts**`
          : `✅ **${username}** a trouvé ! **+1 pt**`
      );

    } else {
      recordAnswer(userId, username, 0, false);
      const total = data.scores[userId]?.points ?? 0;

      // DM de confirmation
      await sendDM(message.author,
        `❌ **Mauvaise réponse.**\n+0 pt\n📊 Total : **${total} pts**`
      );
    }
  }
});

client.login(TOKEN);
