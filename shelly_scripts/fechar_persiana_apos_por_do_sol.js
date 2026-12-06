// Fecha a persiana uma hora depois do pôr do sol.
//
// Pré-requisitos:
// - Shelly Gen2+ configurado no perfil "cover".
// - Localização, fuso horário e hora corretos no dispositivo.
// - A persiana deve estar calibrada se se pretender usar a posição percentual.

const cover_id = 0;
const horario_de_fecho = "@sunset+1h";
let temporizador_de_fecho = null;

function registar(mensagem) {
  if (typeof print === "function") {
    print(mensagem);
  }
}

function fechar_se_necessario() {
  const estado = Shelly.getComponentStatus("cover", cover_id);

  if (!estado) {
    registar("Não foi possível obter o estado da persiana.");
    agendar_proximo_fecho();
    return;
  }

  // Uma persiana já fechada, ou que está a fechar, não precisa de novo comando.
  if (estado.state === "closed" || estado.state === "closing" ||
      estado.current_pos === 0) {
    registar("A persiana já está fechada ou a fechar.");
    agendar_proximo_fecho();
    return;
  }

  Shelly.call("Cover.Close", { id: cover_id }, function(result, error_code, error_message) {
    if (error_code !== 0) {
      registar("Erro ao fechar a persiana: " + error_message);
    } else {
      registar("Comando de fecho enviado à persiana.");
    }

    agendar_proximo_fecho();
  });
}

function agendar_proximo_fecho() {
  if (temporizador_de_fecho !== null) {
    Timer.clear(temporizador_de_fecho);
    temporizador_de_fecho = null;
  }

  Shelly.call("Schedule.Eval", { timespec: horario_de_fecho }, function(resultado, error_code, error_message) {
    let espera_ms;

    if (error_code !== 0 || !resultado || resultado.next === undefined) {
      registar("Não foi possível calcular o próximo pôr do sol: " + error_message);
      // Tenta novamente dentro de uma hora, sem criar escritas persistentes.
      temporizador_de_fecho = Timer.set(60 * 60 * 1000, false, agendar_proximo_fecho);
      return;
    }

    espera_ms = (resultado.next - resultado.now) * 1000;
    // Protege contra uma alteração de hora entre o cálculo e o agendamento.
    if (espera_ms < 1000) {
      espera_ms = 1000;
    }

    temporizador_de_fecho = Timer.set(espera_ms, false, fechar_se_necessario);
    registar("Próxima verificação da persiana agendada.");
  });
}

agendar_proximo_fecho();
